import { beforeEach, describe, expect, it, vi } from "vitest";
import { insights } from "@/test/ai-fixtures";

const docs = new Map<string, unknown>();
const isOwner = vi.fn();
const ask = vi.fn();
const generateBrief = vi.fn();
const sendBackup = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => structuredClone(docs.get(k) ?? null),
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));
vi.mock("@/lib/portfolio/maintenance", () => ({ rotateKeys: vi.fn(), sendBackup: () => sendBackup() }));
vi.mock("@/lib/analysis/load", () => ({ loadInsights: async () => insights }));
vi.mock("@/lib/portfolio/snapshots", () => ({ loadSnapshots: async () => [], melbourneDate: () => "2026-12-15" }));
vi.mock("@/lib/ai/chat", () => ({ MAX_QUESTION: 2000, ask: (...a: unknown[]) => ask(...a) }));
vi.mock("@/lib/ai/briefs", () => ({
  generateBrief: (...a: unknown[]) => generateBrief(...a),
  loadBriefs: async () => docs.get("briefs") ?? [],
  markDelivered: async (id: string) =>
    void docs.set("briefs", (docs.get("briefs") as { id: string }[]).map((b) => (b.id === id ? { ...b, delivered: true } : b))),
}));

const jobs = await import("@/app/api/jobs/[job]/route");
const telegram = await import("@/app/api/telegram/handle/route");
const actions = await import("@/app/portfolio/alerts/actions");

const sent: { url: string; body: Record<string, unknown> }[] = [];
let telegramStatus = 200;
const messages = () => sent.filter((s) => s.url.endsWith("/sendMessage")).map((s) => s.body);

const post = (path: string, body: unknown = {}, auth: string | null = "Bearer job-secret") =>
  new Request(`https://example.test${path}`, { method: "POST", body: JSON.stringify(body), headers: auth ? { authorization: auth } : {} });
const runJob = (job: string, auth?: string | null) => jobs.POST(post(`/api/jobs/${job}`, {}, auth), { params: Promise.resolve({ job }) });
const update = (text: string, from: unknown = 42, chat: object = { id: 42, type: "private" }) => ({ update_id: 1, message: { text, from: { id: from }, chat } });

beforeEach(() => {
  docs.clear();
  sent.length = 0;
  telegramStatus = 200;
  isOwner.mockReset().mockResolvedValue(false);
  ask.mockReset().mockResolvedValue({ text: "**Yes.**", sources: [], costUsd: 0 });
  generateBrief.mockReset().mockImplementation(async (kind: string, o?: { scheduled?: boolean }) => {
    const b = { id: "b1", kind, createdAt: new Date().toISOString(), telegram: "short brief", scheduled: o?.scheduled };
    docs.set("briefs", [b]);
    return b;
  });
  vi.stubEnv("JOBS_SECRET", "job-secret");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:bot-token");
  vi.stubEnv("ALLOWED_TELEGRAM_USER_ID", "42");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
    if (!String(url).startsWith("https://api.telegram.org/")) return Response.json([], { status: 500 });
    sent.push({ url: String(url), body: JSON.parse(init!.body!) });
    return Response.json({ ok: telegramStatus === 200, description: "nope" }, { status: telegramStatus });
  });
});

describe("machine endpoints", () => {
  it.each([null, "Bearer wrong", "Bearer job-secreX", "job-secret"])("404 with authorization %s", async (auth) => {
    expect((await runJob("alerts", auth)).status).toBe(404);
    expect((await telegram.POST(post("/api/telegram/handle", update("hi"), auth))).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("404 for everyone when JOBS_SECRET is unset", async () => {
    vi.stubEnv("JOBS_SECRET", "");
    expect((await runJob("alerts", "Bearer ")).status).toBe(404);
    expect((await runJob("alerts", "Bearer undefined")).status).toBe(404);
  });

  it("404 for unknown jobs", async () => {
    expect((await runJob("sell")).status).toBe(404);
  });

  it("spends nothing while Telegram isn't set up", async () => {
    vi.stubEnv("ALLOWED_TELEGRAM_USER_ID", "");
    expect((await runJob("asia")).status).toBe(503);
    expect(generateBrief).not.toHaveBeenCalled();
  });
});

describe("only the owner gets answers", () => {
  it.each([
    ["another user", update("hi", 7, { id: 7, type: "private" })],
    ["a group containing the owner", update("hi", 42, { id: -100, type: "group" })],
    ["a spoofed chat", update("hi", 7, { id: 42, type: "private" })],
    ["no sender", { message: { text: "hi", chat: { id: 42, type: "private" } } }],
    ["junk", "x"],
  ])("ignores %s silently", async (_, u) => {
    const res = await telegram.POST(post("/api/telegram/handle", u));
    expect(await res.json()).toEqual({ status: "ignored" });
    expect(sent).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("ignores everyone when no owner is configured", async () => {
    vi.stubEnv("ALLOWED_TELEGRAM_USER_ID", "");
    const res = await telegram.POST(post("/api/telegram/handle", update("hi", undefined, { id: "", type: "private" })));
    expect(await res.json()).toEqual({ status: "ignored" });
  });

  it("answers the owner, remembers the conversation and returns no content to the worker", async () => {
    const res = await telegram.POST(post("/api/telegram/handle", update("add ETH?")));
    expect(await res.json()).toEqual({ status: "ok" });
    expect(messages()).toMatchObject([{ chat_id: "42", text: "<b>Yes.</b>" }]);
    await telegram.POST(post("/api/telegram/handle", update("why?")));
    expect(ask.mock.calls[1][0]).toHaveLength(3);
  });

  it("commands work without Claude", async () => {
    for (const c of ["/radar", "/networth", "/deploy 1000", "/alerts", "/help", "/nonsense"]) {
      await telegram.POST(post("/api/telegram/handle", update(c)));
    }
    expect(messages()).toHaveLength(6);
    expect(messages()[0].text).toContain("BTC");
    expect(messages()[2].text).toContain("$1,000.00");
    expect(ask).not.toHaveBeenCalled();
  });
});

it("/backup makes one for the owner only, and says why when it can't", async () => {
  sendBackup.mockReset().mockResolvedValueOnce("sent").mockResolvedValueOnce("rotate-first");
  await telegram.POST(post("/api/telegram/handle", update("/backup", 7, { id: 7, type: "private" })));
  expect(sendBackup).not.toHaveBeenCalled();
  await telegram.POST(post("/api/telegram/handle", update("/backup")));
  await telegram.POST(post("/api/telegram/handle", update("/backup")));
  expect(sendBackup).toHaveBeenCalledTimes(2);
  expect(messages().map((m) => m.text)).toEqual([expect.stringContaining("Backup sent"), expect.stringContaining("can't make a backup")]);
});

describe("journal commands", () => {
  const say = (t: string) => telegram.POST(post("/api/telegram/handle", update(t)));

  it("logs a buy with its reason, and nothing when it is incomplete", async () => {
    await say("/bought 0.01 BTC");
    await say("/bought crypto lots BTC 45000");
    expect(docs.get("journal")).toBeUndefined();
    await say("/bought crypto 0.01 BTC 45,000 oversold and cheap");
    expect(docs.get("journal")).toMatchObject([{ symbol: "BTC", qty: 0.01, price: 45000, date: "2026-12-15", thesis: "oversold and cheap" }]);
    expect(messages().at(-1)!.text).toContain("$450.00");
  });

  it("watches and unwatches", async () => {
    await say("/watch stock NVDA");
    expect(docs.get("watchlist")).toMatchObject([{ market: "stock", symbol: "NVDA" }]);
    await say("/unwatch nvda");
    expect(docs.get("watchlist")).toEqual([]);
  });
});

it("/orders lists what is scheduled, waiting and done, without changing anything", async () => {
  const say = () => telegram.POST(post("/api/telegram/handle", update("/orders")));
  await say();
  expect(messages().at(-1)!.text).toContain("No orders yet");
  const draft = { symbol: "VOO", type: "MARKET", by: "usd", size: 5, limitUsd: null, runAt: Date.parse("2026-12-15T14:35:00Z") };
  docs.set("scheduled-orders", [{ id: "s", draft }]);
  const order = { id: "o", symbol: "NVDA", shares: 0.5, estPriceUsd: 120, fillPriceUsd: 121, filledShares: 0.5, status: "filled", placedAt: 0 };
  docs.set("orders", [order]);
  const before = JSON.stringify([...docs]);
  await say();
  const text = String(messages().at(-1)!.text);
  expect(text).toMatch(/\$5\.00 of VOO, market order, Tue,? 15 Dec.*9:35.*New York time/);
  expect(text).toContain("0.5 NVDA at $121.00");
  expect(JSON.stringify([...docs])).toBe(before);
});

describe("scheduled jobs", () => {
  it("sends a brief once; the midnight one is silent", async () => {
    expect(await (await runJob("us-pre")).json()).toEqual({ status: "sent" });
    expect(messages()).toMatchObject([{ text: "short brief", disable_notification: true }]);
    expect(await (await runJob("us-pre")).json()).toEqual({ status: "already-sent" });
    expect(generateBrief).toHaveBeenCalledTimes(1);
  });

  it("re-sends instead of re-writing after a Telegram failure", async () => {
    telegramStatus = 500;
    expect((await runJob("asia")).status).toBe(500);
    telegramStatus = 200;
    expect(await (await runJob("asia")).json()).toEqual({ status: "sent" });
    expect(generateBrief).toHaveBeenCalledTimes(1);
  });

  it("alerts go out in one message, aren't repeated, and retry if sending failed", async () => {
    telegramStatus = 500;
    expect((await runJob("alerts")).status).toBe(500);
    telegramStatus = 200;
    sent.length = 0;
    expect(await (await runJob("alerts")).json()).toEqual({ status: "ok", alerts: 2 }); // BTC zone + dip
    expect(messages()).toHaveLength(1);
    expect(await (await runJob("alerts")).json()).toEqual({ status: "ok", alerts: 0 });
    expect(messages()).toHaveLength(1);
  });

  it("never leaks the bot token in errors", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      throw new Error(`failed: ${url}`);
    });
    await runJob("alerts");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("bot-token");
  });
});

describe("alert settings actions", () => {
  const form = (o: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o)) fd.set(k, v);
    return fd;
  };
  const level = { symbol: "btc", market: "crypto", direction: "below", price: "40000" };

  it("non-owners can't change or send anything", async () => {
    const prev = { ok: false };
    expect((await actions.updateAlerts(prev, form({}))).message).toBe("Not found.");
    expect((await actions.addLevel(prev, form(level))).message).toBe("Not found.");
    expect((await actions.sendTest()).message).toBe("Not found.");
    await actions.removeLevel("x");
    expect(docs.size).toBe(0);
    expect(sent).toEqual([]);
  });

  it("owner adds a level, and saving settings keeps it", async () => {
    isOwner.mockResolvedValue(true);
    expect((await actions.addLevel({ ok: false }, form(level))).ok).toBe(true);
    await actions.updateAlerts({ ok: false }, form({ buyZone: "on", majorsDipPct: "15" }));
    expect(docs.get("alerts")).toMatchObject({ buyZone: true, bigDip: false, majorsDipPct: 15, levels: [{ symbol: "BTC", price: 40000 }] });
  });
});
