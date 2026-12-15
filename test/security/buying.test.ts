import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderRecord } from "@/lib/schwab/order";

const docs = new Map<string, unknown>();
const claimed = new Set<string>();
const isOwner = vi.fn();
const sendToOwner = vi.fn();
let cashUsd = 500;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/portfolio/snapshots", () => ({ melbourneDate: () => "2026-12-16" }));
vi.mock("@/lib/portfolio/once", () => ({ claimOnce: async (k: string) => !claimed.has(k) && !!claimed.add(k) }));
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => structuredClone(docs.get(k) ?? null),
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));
vi.mock("@/lib/telegram/api", () => ({ SITE_URL: "https://x.test", telegramConfigured: () => true, sendToOwner: (...a: unknown[]) => sendToOwner(...a) }));
vi.mock("@/lib/schwab/brokerage", () => ({ getBrokerage: async () => ({ status: "ok", data: { cashUsd, totalUsd: 1, positions: [] } }) }));

const { confirmBuy, reviewBuy } = await import("@/app/portfolio/stocks/order-actions");
const { syncOrders } = await import("@/lib/schwab/orders");

// A small pretend Schwab.
let price = 50;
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
const form = (amount = "50", symbol = "VOO") => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ symbol, amount, reason: "cheap" })) fd.set(k, v);
  return fd;
};
const review = async (amount?: string) => {
  const r = await reviewBuy({ step: "form" }, form(amount));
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
    if (init.method === "POST" && url.endsWith("/previewOrder")) return Response.json(preview);
    if (init.method === "POST" && url.endsWith("/orders")) {
      placed.push({ url, body: JSON.parse(init.body!) });
      return place();
    }
    if (url.endsWith("/accountNumbers")) return Response.json([{ accountNumber: "1", hashValue: "A".repeat(64) }]);
    if (url.includes("/quotes")) return Response.json({ VOO: { quote: { askPrice: price } } });
    if (url.includes("/markets?")) {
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
    expect(t).toMatchObject({ symbol: "VOO", shares: 1, priceUsd: 50 });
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

it("only the owner's confirm action (and the page's on/off check) can reach the code that buys", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx|mjs)$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []));
  const all = ["app", "lib", "worker"].flatMap(files).map((f) => ({ f, src: readFileSync(f, "utf8") }));
  const using = (re: RegExp) => all.filter((x) => re.test(x.src)).map((x) => x.f).sort();
  expect(using(/placeBuy/)).toEqual(["app/portfolio/stocks/order-actions.ts", "lib/schwab/place.ts"]);
  expect(using(/confirmBuy|order-actions/)).toEqual(["app/portfolio/stocks/BuyTicket.tsx", "app/portfolio/stocks/order-actions.ts"]);
  expect(using(/schwab\/place"|\.\/place"/)).toEqual(["app/portfolio/stocks/order-actions.ts", "app/portfolio/stocks/page.tsx"]);
  expect(using(/"SELL"/)).toEqual([]);
});
