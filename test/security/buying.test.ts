import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderRecord } from "@/lib/schwab/order";

const docs = new Map<string, unknown>();
const claimed = new Set<string>();
let locks: Promise<unknown> = Promise.resolve();
const isOwner = vi.fn();
const sendToOwner = vi.fn();
let cashUsd = 500;
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/portfolio/snapshots", () => ({ melbourneDate: () => "2026-12-16" }));
vi.mock("@/lib/portfolio/once", () => ({
  claimOnce: async (k: string) => !claimed.has(k) && !!claimed.add(k),
  withLock: async (_: string, fn: () => unknown) => {
    const run = locks.then(fn);
    locks = run.then(() => {}, () => {});
    return run;
  },
}));
vi.mock("@/lib/analysis/load", () => ({ loadInsights: vi.fn() }));
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => structuredClone(docs.get(k) ?? null),
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));
vi.mock("@/lib/telegram/api", () => ({ SITE_URL: "https://x.test", telegramConfigured: () => true, sendToOwner: (...a: unknown[]) => sendToOwner(...a) }));
vi.mock("@/lib/schwab/brokerage", () => ({ getBrokerage: async () => ({ status: "ok", data: { cashUsd, totalUsd: 1, positions: [] } }) }));

const { cancelOrder, cancelScheduled, confirmBuy, lookupStock, reviewBuy } = await import("@/app/portfolio/stocks/order-actions");
const { syncOrders } = await import("@/lib/schwab/orders");
const { runScheduled } = await import("@/lib/schwab/scheduled");
const { POST: runJob } = await import("@/app/api/jobs/[job]/route");
const { GET: deskLookup, POST: deskOrders } = await import("@/app/api/desk/orders/route");

// A small pretend Schwab.
let price = 50;
let down = false;
const cancelled: string[] = [];
let marketOpen = true;
let preview: unknown = {};
let place: () => Response | Promise<Response>;
let schwabOrders: Record<string, unknown>[] = [];
const placed: { url: string; body: { orderLegCollection: { instruction: string; quantity: number }[] } }[] = [];
const schwabOrder = (o: object = {}) => ({
  orderId: 777, status: "FILLED", filledQuantity: 1, enteredTime: new Date().toISOString(),
  orderLegCollection: [{ instruction: "BUY", quantity: 1, instrument: { symbol: "VOO" } }],
  orderActivityCollection: [{ executionLegs: [{ quantity: 1, price: 49.9 }] }],
  ...o,
});
const orders = () => (docs.get("orders") ?? []) as OrderRecord[];
const form = (size = "50", o: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ symbol: "VOO", type: "MARKET", by: "usd", size, when: "now", reason: "cheap", ...o })) fd.set(k, v);
  return fd;
};
const review = async (size?: string, o?: Record<string, string>) => {
  const r = await reviewBuy({ step: "form" }, form(size, o));
  if (r.step !== "review") throw new Error(`no review: ${r.message}`);
  return r.ticket;
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-15T16:00:00Z"), shouldAdvanceTime: true, advanceTimeDelta: 200 });
  docs.clear();
  claimed.clear();
  placed.length = 0;
  schwabOrders = [schwabOrder()];
  cashUsd = 500;
  price = 50;
  down = false;
  cancelled.length = 0;
  locks = Promise.resolve();
  marketOpen = true;
  preview = { orderStrategy: { status: "ACCEPTED" }, orderValidationResult: { rejects: [] } };
  place = () => new Response(null, { status: 201, headers: { location: "https://api.schwabapi.com/trader/v1/accounts/X/orders/777" } });
  isOwner.mockReset().mockResolvedValue(true);
  sendToOwner.mockReset().mockResolvedValue(undefined);
  docs.set("schwab-tokens", { access: "a", accessExpires: Date.now() + 1e7, refresh: "r", connectedAt: Date.now() });
  vi.stubEnv("SCHWAB_CLIENT_ID", "id");
  vi.stubEnv("SCHWAB_CLIENT_SECRET", "secret");
  vi.stubEnv("ORDERS_ENABLED", "1");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ORDER_MAX_USD", "");
  vi.stubEnv("ORDER_DAILY_MAX_USD", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: string, init: { method?: string; body?: string }) => {
    const url = String(input);
    if (down) throw new Error("Schwab is down");
    if (url.endsWith("/oauth/token")) return Response.json({ access_token: "a2", refresh_token: "r", expires_in: 1800 }); // overnight renewal
    if (init.method === "DELETE") {
      cancelled.push(url);
      return new Response(null, { status: 200 });
    }
    if (init.method === "POST" && url.endsWith("/previewOrder")) return Response.json(preview);
    if (init.method === "POST" && url.endsWith("/orders")) {
      placed.push({ url, body: JSON.parse(init.body!) });
      return place();
    }
    if (url.endsWith("/accountNumbers")) return Response.json([{ accountNumber: "1", hashValue: "A".repeat(64) }]);
    if (url.includes("/quotes")) return Response.json({ VOO: { quote: { askPrice: price } } });
    if (url.includes("/markets?")) {
      const day = url.match(/date=(\d{4}-\d{2}-\d{2})/)?.[1];
      if (day) {
        const holiday = day === "2026-12-17" || [0, 6].includes(new Date(day).getUTCDay());
        return Response.json({ equity: { EQ: holiday ? { isOpen: false } : { isOpen: false, sessionHours: { regularMarket: [{ start: `${day}T09:30:00-05:00`, end: `${day}T16:00:00-05:00` }] } } } });
      }
      return Response.json({ equity: { EQ: { isOpen: marketOpen, sessionHours: { regularMarket: [{ start: "2026-12-15T09:30:00-05:00", end: "2026-12-15T16:00:00-05:00" }] } } } });
    }
    if (url.includes("/orders?")) return Response.json(schwabOrders);
    if (/\/orders\/\d+$/.test(url)) return Response.json(schwabOrders[0]);
    throw new Error(`unexpected ${url}`);
  });
});

describe("a normal buy", () => {
  it("reviews without buying, then buys once, journals it and tells the owner", async () => {
    const t = await review();
    expect(t).toMatchObject({ draft: { symbol: "VOO" }, shares: 1, priceUsd: 50, amountUsd: 50 });
    expect(placed).toEqual([]);
    expect(await confirmBuy(t.id)).toMatchObject({ done: true, ok: true });
    expect(placed).toHaveLength(1);
    expect(placed[0].body.orderLegCollection).toEqual([{ instruction: "BUY", quantity: 1, instrument: { symbol: "VOO", assetType: "EQUITY" } }]);
    expect(orders()[0]).toMatchObject({ status: "filled", schwabId: "777", fillPriceUsd: 49.9 });
    expect(docs.get("journal")).toMatchObject([{ id: t.id, symbol: "VOO", qty: 1, price: 49.9, thesis: "cheap" }]);
    expect(sendToOwner).toHaveBeenCalledTimes(1);
  });

  it("two clicks at once still buy only once", async () => {
    const t = await review();
    const r = await Promise.all([confirmBuy(t.id), confirmBuy(t.id)]);
    expect(placed).toHaveLength(1);
    expect(r.filter((x) => x.done)).toHaveLength(1);
    expect((await confirmBuy(t.id)).ok).toBe(false);
    expect(placed).toHaveLength(1);
  });

  it("sends limit orders with their price, even while the market is closed", async () => {
    marketOpen = false;
    schwabOrders = [schwabOrder({ status: "WORKING", filledQuantity: 0, orderActivityCollection: [] })];
    const t = await review("50", { type: "LIMIT", limit: "40", duration: "GTC" });
    expect(t).toMatchObject({ shares: 1.25, priceUsd: 40 });
    expect(await confirmBuy(t.id)).toMatchObject({ done: true, ok: true });
    expect(placed[0].body).toMatchObject({ orderType: "LIMIT", price: "40.00", duration: "GOOD_TILL_CANCEL" });
  });

  it("keeps cash promised to a waiting order from being spent twice", async () => {
    schwabOrders = [schwabOrder({ status: "WORKING", filledQuantity: 0, orderActivityCollection: [] })];
    await confirmBuy((await review("400", { type: "LIMIT", limit: "40" })).id);
    expect(await reviewBuy({ step: "form" }, form("150"))).toMatchObject({ step: "form", message: expect.stringContaining("available Schwab cash ($100.00)") });
  });

  it("refuses a buy stop below the market, which would fire at once", async () => {
    expect(await reviewBuy({ step: "form" }, form("50", { type: "STOP", stop: "45" }))).toMatchObject({ step: "form", message: expect.stringContaining("above the current price") });
  });

  it("settles a slow fill later, exactly once", async () => {
    schwabOrders = [schwabOrder({ status: "WORKING", filledQuantity: 0, orderActivityCollection: [] })];
    await confirmBuy((await review()).id);
    expect(orders()[0].status).toBe("working");
    expect(docs.get("journal")).toBeUndefined();
    schwabOrders = [schwabOrder()];
    await syncOrders();
    await syncOrders();
    expect(docs.get("journal")).toHaveLength(1);
    expect(sendToOwner).toHaveBeenCalledTimes(1);
  });
});

describe("nothing is bought when", () => {
  const refuse = async (arrange: (id: string) => void | Promise<void>) => {
    const t = await review();
    await arrange(t.id);
    const r = await confirmBuy(t.id);
    expect(r).toMatchObject({ done: false, ok: false });
    expect(placed).toEqual([]);
  };
  it("the caller isn't the owner", () => refuse(() => void isOwner.mockResolvedValue(false)));
  it("ordering is switched off", () => refuse(() => void vi.stubEnv("ORDERS_ENABLED", "")));
  it("running outside production", () => refuse(() => void vi.stubEnv("NODE_ENV", "development")));
  it("the review has expired", () => refuse(() => void vi.setSystemTime(Date.now() + 91_000)));
  it("the market has closed", () => refuse(() => void (marketOpen = false)));
  it("the price has jumped", () => refuse(() => void (price = 51)));
  it("the cash is gone", () => refuse(() => void (cashUsd = 49)));
  it("the limit was lowered", () => refuse(() => void vi.stubEnv("ORDER_MAX_USD", "40")));
  it("a newer review replaced this one", () => refuse(async () => void (await review())));

  it("the ticket id is made up", async () => {
    await review();
    expect((await confirmBuy("nope")).ok).toBe(false);
    expect(placed).toEqual([]);
  });

  it("Schwab's preview rejects it, so no ticket is even created", async () => {
    preview = { orderValidationResult: { rejects: [{ activityMessage: "Not eligible for fractions" }] } };
    expect(await reviewBuy({ step: "form" }, form())).toMatchObject({ step: "form", message: expect.stringContaining("Not eligible") });
    expect(docs.get("order-ticket")).toBeUndefined();
  });
});

describe("daily limit", () => {
  it("adds up orders, including ones with an unclear outcome", async () => {
    cashUsd = 5000;
    place = () => Promise.reject(new Error("timeout"));
    schwabOrders = [];
    await confirmBuy((await review("600")).id);
    expect(orders()[0].status).toBe("unknown");
    expect(await reviewBuy({ step: "form" }, form("500"))).toMatchObject({ step: "form", message: expect.stringContaining("$400.00 left") });
    expect((await reviewBuy({ step: "form" }, form("400"))).step).toBe("review");
  });
});

describe("when Schwab's answer is lost", () => {
  it("never retries, warns, and later finds the real order", async () => {
    place = () => new Response(null, { status: 502 });
    schwabOrders = [];
    const r = await confirmBuy((await review()).id);
    expect(r).toMatchObject({ done: true, ok: false, message: expect.stringContaining("Check your Schwab account") });
    expect(placed).toHaveLength(1);
    schwabOrders = [schwabOrder()];
    await syncOrders();
    expect(orders()[0]).toMatchObject({ status: "filled", schwabId: "777" });
  });

  it("gives up after 15 minutes if Schwab has no such order", async () => {
    place = () => Promise.reject(new Error("reset"));
    schwabOrders = [schwabOrder({ orderLegCollection: [{ instruction: "BUY", quantity: 2, instrument: { symbol: "VOO" } }] })]; // someone else's order
    await confirmBuy((await review()).id);
    await syncOrders();
    expect(orders()[0].status).toBe("unknown");
    await syncOrders(Date.now() + 16 * 60_000);
    expect(orders()[0].status).toBe("not-placed");
    expect(docs.get("journal")).toBeUndefined();
  });

  it("reports a plain refusal as refused", async () => {
    place = () => Response.json({ message: "Insufficient funds" }, { status: 400 });
    expect(await confirmBuy((await review()).id)).toMatchObject({ done: true, ok: false, message: expect.stringContaining("Insufficient funds") });
    expect(orders()[0].status).toBe("rejected");
  });
});

describe("scheduled orders", () => {
  // The pretend clock starts Tuesday 11:00 in New York = Wednesday 03:00 in Melbourne.
  const later = (o: Record<string, string> = {}) => ({ when: "later", runAt: "2026-12-16T09:35", ...o }); // Wed 9:35 New York
  const due = Date.parse("2026-12-16T14:35:00Z");
  const schedule = async (size?: string, o?: Record<string, string>) => {
    const t = await review(size, later(o));
    expect(await confirmBuy(t.id)).toMatchObject({ done: true, ok: true });
    return t.id;
  };
  const list = () => (docs.get("scheduled-orders") ?? []) as { id: string }[];
  const at = (t: number) => {
    vi.setSystemTime(t);
    return runScheduled(t);
  };
  const openOn = () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) =>
      String(u).endsWith("/markets?markets=equity")
        ? Response.json({ equity: { EQ: { isOpen: marketOpen, sessionHours: { regularMarket: [{ start: "2026-12-16T09:30:00-05:00", end: "2026-12-16T16:00:00-05:00" }] } } } })
        : real(u, i));
  };
  const texts = () => sendToOwner.mock.calls.map((c) => c[0] as string);

  it("buys nothing when scheduled or early, then buys once when due", async () => {
    await schedule();
    expect(placed).toEqual([]);
    openOn();
    expect(await at(due - 60_000)).toBe(0);
    expect(placed).toEqual([]);
    expect(await at(due)).toBe(1);
    expect(placed).toHaveLength(1);
    expect(await at(due + 60_000)).toBe(0);
    expect(placed).toHaveLength(1);
    expect(list()).toEqual([]);
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain("Bought");
  });

  it("two runs at the same instant still buy once", async () => {
    await schedule();
    openOn();
    vi.setSystemTime(due);
    await Promise.all([runScheduled(due), runScheduled(due), runScheduled(due)]);
    expect(placed).toHaveLength(1);
  });

  it("still buys when the price has risen a lot: same dollars, fewer shares", async () => {
    await schedule("50");
    openOn();
    price = 100;
    schwabOrders = [schwabOrder({ filledQuantity: 0.5, orderLegCollection: [{ instruction: "BUY", quantity: 0.5, instrument: { symbol: "VOO" } }] })];
    await at(due);
    expect(placed[0].body.orderLegCollection[0].quantity).toBe(0.5);
  });

  it("respects a highest price only when one was set", async () => {
    await schedule("50", { maxPrice: "55" });
    openOn();
    price = 56;
    await at(due);
    expect(placed).toEqual([]);
    expect(texts()[0]).toContain("above the $55.00 you set");
  });

  it("can be scheduled without the cash, and is skipped with a message if it never arrives", async () => {
    cashUsd = 0;
    const r = await reviewBuy({ step: "form" }, form("50", later()));
    expect(r).toMatchObject({ step: "review", notes: [expect.stringContaining("Add at least $50.00")] });
    if (r.step === "review") await confirmBuy(r.ticket.id);
    openOn();
    await at(due);
    expect(placed).toEqual([]);
    expect(texts()[0]).toMatch(/Skipped[\s\S]*available Schwab cash/);
    expect(list()).toEqual([]);
  });

  it("keeps trying through an outage until that day's close, never into the next day", async () => {
    await schedule();
    openOn();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    await at(due);
    await at(due + 3 * 3_600_000);
    expect(list()).toHaveLength(1);
    vi.stubGlobal("fetch", real);
    await at(due + 3 * 3_600_000 + 60_000);
    expect(placed).toHaveLength(1);

    placed.length = 0;
    vi.setSystemTime(Date.parse("2026-12-15T16:00:00Z"));
    docs.delete("orders");
    await schedule();
    await at(due + 24 * 3_600_000);
    expect(placed).toEqual([]);
    expect(texts().at(-1)).toContain("Skipped");
  });

  it("a cancelled order never runs", async () => {
    const id = await schedule();
    isOwner.mockResolvedValue(false);
    expect((await cancelScheduled(id)).ok).toBe(false);
    isOwner.mockResolvedValue(true);
    expect((await cancelScheduled(id)).ok).toBe(true);
    openOn();
    await at(due);
    expect(placed).toEqual([]);
    expect((await cancelScheduled(id)).ok).toBe(false);
  });

  it.each([
    ["the past", "2026-12-15T10:00"], ["before the open", "2026-12-16T09:00"], ["after the close", "2026-12-16T16:30"], ["a holiday", "2026-12-17T10:00"],
    ["a weekend", "2026-12-19T10:00"], ["more than a week ahead", "2026-12-28T10:00"], ["nonsense", "soon"],
  ])("can't be set for %s", async (_, runAt) => {
    docs.set("schwab-tokens", { ...(docs.get("schwab-tokens") as object), connectedAt: Date.now() });
    expect((await reviewBuy({ step: "form" }, form("50", later({ runAt })))).step).toBe("form");
  });

  it("warns up front when the Schwab login would run out first", async () => {
    docs.set("schwab-tokens", { ...(docs.get("schwab-tokens") as object), connectedAt: Date.now() - 6.5 * 86_400_000 });
    expect(await reviewBuy({ step: "form" }, form("50", later()))).toMatchObject({ step: "form", message: expect.stringContaining("login runs out") });
  });

  it("the job endpoint needs the secret and takes no order from its caller", async () => {
    vi.stubEnv("JOBS_SECRET", "job");
    const call = (auth: string) =>
      runJob(new Request("https://x.test/api/jobs/orders", { method: "POST", headers: { authorization: auth }, body: JSON.stringify({ symbol: "GME", size: 999 }) }), { params: Promise.resolve({ job: "orders" }) });
    expect((await call("Bearer nope")).status).toBe(404);
    expect(await (await call("Bearer job")).json()).toEqual({ status: "idle" });
    expect(placed).toEqual([]);
  });
});

describe("cancelling at Schwab", () => {
  it("cancels a waiting order, for the owner only", async () => {
    schwabOrders = [schwabOrder({ status: "WORKING", filledQuantity: 0, orderActivityCollection: [] })];
    const t = await review("50", { type: "LIMIT", limit: "40" });
    await confirmBuy(t.id);
    isOwner.mockResolvedValue(false);
    expect((await cancelOrder(t.id)).ok).toBe(false);
    expect(cancelled).toEqual([]);
    isOwner.mockResolvedValue(true);
    schwabOrders = [schwabOrder({ status: "CANCELED", filledQuantity: 0, orderActivityCollection: [] })];
    expect((await cancelOrder(t.id)).ok).toBe(true);
    expect(cancelled[0]).toMatch(/\/orders\/777$/);
    expect(orders()[0].status).toBe("canceled");
  });
});

describe("the desk's order address", () => {
  const order = { symbol: "VOO", type: "MARKET", by: "usd", size: "50", when: "now", reason: "cheap" };
  const post = (body: unknown, origin: string | null = "https://x.test") =>
    deskOrders(new Request("https://x.test/api/desk/orders", { method: "POST", headers: origin ? { origin } : {}, body: JSON.stringify(body) }));
  const reviewed = async () => ((await (await post({ do: "review", order })).json()) as { ticket: { id: string } }).ticket.id;

  it("reviews, then buys exactly what was reviewed, once", async () => {
    const id = await reviewed();
    expect(placed).toEqual([]);
    // Anything else in the confirm request is ignored.
    const r = await post({ do: "confirm", id, order: { ...order, symbol: "GME", size: "999" }, shares: 99 });
    expect(await r.json()).toMatchObject({ done: true, ok: true });
    expect(placed.map((p) => p.body.orderLegCollection)).toEqual([[{ instruction: "BUY", quantity: 1, instrument: { symbol: "VOO", assetType: "EQUITY" } }]]);
    expect(await (await post({ do: "confirm", id })).json()).toMatchObject({ done: false, ok: false });
    expect(placed).toHaveLength(1);
  });

  it("can't be used from another website", async () => {
    const id = await reviewed();
    for (const origin of ["https://evil.test", "null", null]) expect((await post({ do: "confirm", id }, origin)).status).toBe(404);
    expect(placed).toEqual([]);
  });

  it("is a plain 404 for anyone but the owner", async () => {
    const id = await reviewed();
    isOwner.mockResolvedValue(false);
    for (const what of ["review", "confirm", "cancel", "cancel-scheduled"]) expect((await post({ do: what, id, order })).status).toBe(404);
    expect((await deskLookup(new Request("https://x.test/api/desk/orders?symbol=VOO"))).status).toBe(404);
    expect(placed).toEqual([]);
  });

  it("refuses anything it doesn't recognise", async () => {
    for (const body of [null, [], {}, { do: "buy", order }, { do: "confirm", id: { $ne: 1 } }, { do: "review", order: "VOO" }]) {
      await reviewed();
      await post(body);
    }
    expect(placed).toEqual([]);
  });
});

it("stock lookups are owner only", async () => {
  isOwner.mockResolvedValue(false);
  expect(await lookupStock("VOO")).toEqual({ error: "Not found." });
});

it("only orders the owner confirmed can reach the code that buys", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx|mjs)$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []));
  const all = ["app", "desk", "lib", "worker"].flatMap(files).map((f) => ({ f, src: readFileSync(f, "utf8").replace(/^import type .*$/gm, "") }));
  const using = (re: RegExp) => all.filter((x) => re.test(x.src)).map((x) => x.f).sort();
  const actions = "app/portfolio/stocks/order-actions.ts";
  expect(using(/placeBuy\(/)).toEqual(["lib/schwab/place.ts", "lib/schwab/submit.ts"]);
  expect(using(/submitOrder\(/)).toEqual([actions, "lib/schwab/scheduled.ts", "lib/schwab/submit.ts"]);
  expect(using(/addScheduled/)).toEqual([actions, "lib/schwab/scheduled-store.ts"]); // only the owner can add to the list
  expect(using(/takeScheduled|cancelAtSchwab/)).toEqual([actions, "lib/schwab/place.ts", "lib/schwab/scheduled-store.ts", "lib/schwab/scheduled.ts"]); // the bot can't cancel
  expect(using(/schwab\/scheduled"/)).toEqual(["app/api/jobs/[job]/route.ts"]);
  expect(using(/order-actions"/)).toEqual(["app/api/desk/orders/route.ts", "app/portfolio/stocks/OrderLists.tsx", "app/portfolio/stocks/buy/BuyScreen.tsx"]);
  expect(using(/\("orders", \{/)).toEqual(["desk/OrderList.tsx", "desk/pages/Buy.tsx", "desk/pages/Orders.tsx"]); // the only screens that send orders or cancel them: the Buy page, the Stocks page, and the Confirm under an order list
  expect(using(/\/api\/desk\//)).toEqual(["app/api/desk/check/route.ts", "desk/source.ts", "lib/desk/rust-jobs.ts", "lib/desk/rust-pages.ts", "lib/desk/rust-stocks.ts"]); // no job, bot or AI code calls the desk's addresses
  expect(using(/from "[./@a-z]*\/source"/)).toEqual(["desk/store.ts"]); // and the screens only send through the store
  const check = all.find((x) => x.f === "app/api/desk/check/route.ts")!.src; // compares answers: it may only read, and never orders
  expect(check).not.toMatch(/orders|\/act/);
  expect([...check.matchAll(/`[^`]*`, \{ method: "\w+"/g)].map((m) => m[0])).toEqual(['`${rust.url}/api/desk/refresh`, { method: "POST"']); // only clears remembered prices
  expect(using(/"SELL"/)).toEqual([]);

  // Work is handed to the Rust server at three addresses. Orders aren't among them, and names outside the list go nowhere.
  const handed = all.find((x) => x.f === "lib/desk/rust-jobs.ts")!.src;
  expect([...handed.matchAll(/`?["`](\/api\/[^"`]*)/g)].map((m) => m[1])).toEqual(["/api/jobs/${job}", "/api/desk/act/${name}", "/api/telegram/handle"]);
  expect(handed.match(/const CHANGES = \[(.*)\];/)![1]).not.toMatch(/order|schwab|buy|cancel/i);
  // Pages are only read from there, and the stocks and orders pages aren't on the list.
  const pages = all.find((x) => x.f === "lib/desk/rust-pages.ts")!.src;
  expect(pages.match(/const PAGES = \[(.*)\];/)![1]).not.toMatch(/order|stocks|act|check/);
  expect([...pages.matchAll(/call\([^;]*method: "\w+"/g)].map((m) => m[0])).toEqual(['call("/api/desk/refresh", { method: "POST"']);
  // Rust is asked to buy in one place, reached from the desk's own order address, which checks the owner and the origin first.
  expect(using(/orderInRust/)).toEqual(["app/api/desk/orders/route.ts", "lib/desk/rust-stocks.ts"]);
  const stocks = all.find((x) => x.f === "lib/desk/rust-stocks.ts")!.src;
  expect([...new Set([...stocks.matchAll(/post(?:<[^(]*>)?\([`"]([^`"]*)/g)].map((m) => m[1]))]).toEqual(["/api/schwab/start", "/api/schwab/finish", "/api/schwab/disconnect", "/api/desk/orders"]);
  expect(pages).toMatch(/req\.method !== "GET"/);
});

it("in Rust too, only what the owner confirmed can reach the code that buys", () => {
  const rust = readdirSync("server/src").map((f) => ({ f, src: readFileSync(join("server/src", f), "utf8").replace(/^\s*\/\/.*$/gm, "") }));
  const using = (re: RegExp) => rust.filter((x) => re.test(x.src)).map((x) => x.f).sort();
  const src = (f: string) => rust.find((x) => x.f === f)!.src;
  expect(using(/place_buy\(/)).toEqual(["buying.rs", "place.rs"]);
  expect(src("buying.rs").match(/place_buy\(/g)).toHaveLength(1); // in submit
  expect(src("buying.rs").match(/ submit\(/g)).toHaveLength(4); // itself, confirm, the owner's scheduled list, and the owner's confirmed order list
  expect(src("buying.rs").match(/add_scheduled\(/g)).toHaveLength(2); // itself and confirm
  for (const step of ["review", "confirm", "cancel", "cancel_scheduled", "run_scheduled", "confirm_list", "stop_list", "run_list"]) expect(using(new RegExp(`buying::${step}\\(`)), step).toEqual(["web.rs"]);
  // An order list starts only from the owner's Confirm, reached from the desk's order address, by its id.
  expect(src("web.rs")).toMatch(/"list-confirm" => buying::confirm_list\(&app, &x\.id, now\)/);
  // The bot may only look. Nothing Claude can reach mentions buying at all.
  expect([...src("commands.rs").matchAll(/buying::(\w+)/g)].map((m) => m[1])).toEqual(["scheduled", "sync"]);
  for (const f of ["ai.rs", "chat.rs", "order_list.rs", "briefs.rs", "context.rs", "jobs.rs", "alerts.rs", "changes.rs"]) expect(src(f), f).not.toMatch(/buying|place::|place_buy|submit\(|confirm_list/);
  // Saved chats only look at how their lists are going, to decide whether one may be deleted.
  expect([...new Set([...src("chats.rs").matchAll(/buying::(\w+)/g)].map((m) => m[1]))].sort()).toEqual(["order_list", "orders"]);
  // What Claude can reach for an order list only checks it and keeps it for the owner.
  expect([...src("order_list.rs").matchAll(/schwab::(\w+)/g)].map((m) => m[1]).sort()).toEqual(["brokerage", "get", "get", "get", "sign_in_expiry"]);
  expect([...src("order_list.rs").matchAll(/store\.(\w+)/g)].map((m) => m[1]).sort()).toEqual(["read", "read", "read", "write", "write"]);
  // One program address for Schwab. Everything outside place.rs reads, signs in, or asks for a check that buys nothing.
  expect(using(/api\.schwabapi\.com/)).toEqual(["schwab.rs"]);
  expect([...src("schwab.rs").matchAll(/\.post\(/g)]).toHaveLength(2);
  expect(src("schwab.rs")).toMatch(/\/v1\/oauth\/token/);
  expect(src("schwab.rs")).toMatch(/\{hash\}\/previewOrder"/);
  expect(src("schwab.rs")).not.toMatch(/\{hash\}\/orders|\.(put|delete|patch)\(/);
  expect(using(/"SELL/)).toEqual([]);
  expect(using(/retry::never/)).toEqual(["place.rs"]); // an order is never repeated by the connection itself
});
