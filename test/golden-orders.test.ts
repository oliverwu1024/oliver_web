import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { ORDER_TZ, zonedToUtc } from "@/lib/market/zoned";
import { positionRows } from "@/lib/schwab/positions";
import { parseQuotes } from "@/lib/schwab/quotes";
import { parseAccounts } from "@/lib/schwab/parse";
import { askPrice, buildBuy, lastPrice, parseDraft, parseSymbol, readOrder, readPreview, redact, regularSession, regularSessionOpen, reservedUsd, setAside, setAsideOn, sizeOrder, spentToday, type Draft, type OrderRecord, type OrderStatus } from "@/lib/schwab/order";
import { describeDraft } from "@/lib/schwab/scheduled-store";

/**
 * Orders: what is accepted, how many shares it comes to, exactly what is sent,
 * and how Schwab's replies are read. The Rust server must agree on all of it
 * before it may buy anything. See golden.test.ts for how to record again.
 */
vi.mock("@/lib/schwab/oauth", () => ({}));
vi.mock("@/lib/portfolio/secure-store", () => ({}));
const FILE = "server/fixtures/orders.json";
const T = Date.parse("2026-12-15T16:00:00Z");
const tried = <X>(f: () => X): X | null => { try { return f(); } catch { return null; } };

const base = { symbol: "voo", type: "MARKET", by: "usd", size: "50" };
const FORMS: [Record<string, string>, number | null][] = [
  ...["50", "1", "0.99", "1,234.50", "$75.25", " 20 ", "5.001", "5e3", "-5", "", "Infinity", ".5", "5.", "$$5", "999999999", "1.10", "٣"].map((size) => [{ size }, null] as [Record<string, string>, null]),
  ...["0.0771", "1", "0", "0.00001", "3.3333", "12"].map((size) => [{ by: "shares", size }, null] as [Record<string, string>, null]),
  ...["BRK.B", "brk.b", " qqq ", "../x", "", "VOO;", "TOOLONGX", "A", "1AB", "BRK.BB", "A1", "BRK/B"].map((symbol) => [{ symbol }, null] as [Record<string, string>, null]),
  [{ type: "SELL" }, null], [{ type: "market" }, null], [{ by: "euros" }, null],
  [{ type: "LIMIT", limit: "$600.50", duration: "GTC" }, null], [{ type: "LIMIT", limit: "10.005" }, null], [{ type: "LIMIT", limit: "0.1234" }, null], [{ type: "LIMIT" }, null], [{ type: "LIMIT", limit: "0" }, null],
  [{ type: "LIMIT", limit: "1.15" }, null], [{ type: "LIMIT", limit: "4.35" }, null], [{ type: "LIMIT", limit: "1.005" }, null], [{ type: "LIMIT", limit: "0.5" }, null],
  [{ type: "STOP", stop: "700" }, null], [{ type: "STOP" }, null], [{ type: "STOP", stop: "700.123" }, null], [{ type: "STOP_LIMIT", stop: "700", limit: "705" }, null], [{ type: "STOP_LIMIT", stop: "700", limit: "690" }, null],
  [{ limit: "1", stop: "2", duration: "GTC", maxPrice: "9" }, null],
  [{}, T], [{ maxPrice: "650" }, T], [{ maxPrice: "lots" }, T], [{ maxPrice: " " }, T], [{ maxPrice: "650.1234" }, T], [{ type: "LIMIT", limit: "600", maxPrice: "x" }, T],
  [{ reason: `  ${"why ".repeat(300)}` }, null], [{ by: "shares", size: "2", type: "LIMIT", limit: "33.33", reason: "dip" }, null],
];
const ASKS = [641.02, 50, 7.13, 0.0213, 1234.56];

const buyAt = (o: object = {}) => ({
  orderId: 777, status: "FILLED", filledQuantity: 1, enteredTime: "2026-12-15T16:00:00+0000",
  orderLegCollection: [{ instruction: "BUY", quantity: 1, instrument: { symbol: "VOO" } }],
  orderActivityCollection: [{ executionLegs: [{ quantity: 0.4, price: 49.9 }, { quantity: 0.6, price: 50.1 }, { quantity: "x" }] }, {}], ...o,
});
const REPLIES: unknown[] = [
  buyAt(), buyAt({ orderId: "88", status: "WORKING", filledQuantity: 0, orderActivityCollection: [] }), buyAt({ status: "REJECTED", statusDescription: "Not for account 123456789 today" }),
  ...["CANCELED", "EXPIRED", "REPLACED", "PENDING_ACTIVATION", null].map((status) => buyAt({ status })), buyAt({ orderId: null }), buyAt({ orderLegCollection: [] }), null, [], "x",
  buyAt({ orderLegCollection: [{ instruction: "SELL", quantity: 1, instrument: { symbol: "VOO" } }] }), buyAt({ orderLegCollection: [{ instruction: "BUY", quantity: 2, instrument: { symbol: "BRK/B" } }], enteredTime: "2026-12-15T11:00:00-05:00" }),
];
const PREVIEWS: [number, unknown][] = [
  [200, { orderStrategy: { status: "ACCEPTED", accountNumber: "12345678" }, orderValidationResult: { rejects: [] } }], [200, {}], [200, null], [200, []], [400, { message: "Bad" }], [500, null],
  [200, { orderValidationResult: { rejects: [{ activityMessage: "Not eligible for fractions" }] } }], [200, { a: { Rejects: ["no"] } }],
  [201, { x: 1, orderValidationResult: { alerts: ["Account 1234567890 is new"], warns: [{ activityMessage: " Careful " }, { activityMessage: "Careful" }] }, tags: ["one", "two"], list: [] }],
  [401, { error_description: "first", errors: ["second", { detail: "third", id: "ABCDEF0123456789ABCDEF0123456789FF" }] }],
  [400, { errors: Array.from({ length: 12 }, (_, i) => `e${i}`) }],
];
const hours = (start: string, end: string, isOpen: unknown = true) => ({ equity: { EQ: { isOpen, sessionHours: { regularMarket: [{ start, end }] } } } });
const CALENDARS: unknown[] = [
  hours("2026-12-15T09:30:00-05:00", "2026-12-15T16:00:00-05:00"), hours("2026-12-15T09:30:00-05:00", "2026-12-15T16:00:00-05:00", false), hours("2026-11-27T09:30:00-05:00", "2026-11-27T13:00:00-05:00"),
  hours("x", "y"), hours("2026-12-15T16:00:00-05:00", "2026-12-15T09:30:00-05:00"), { equity: { equity: { isOpen: false } } }, {}, null, { equity: null },
];
const record = (o: Partial<OrderRecord>): OrderRecord => ({
  id: "1", schwabId: null, symbol: "VOO", shares: 1, amountUsd: 100, estPriceUsd: 100, reason: "", placedAt: T, status: "working", filledShares: 0, fillPriceUsd: null, ...o,
});
const ORDERS = [
  ...(["submitting", "unknown", "working", "filled", "rejected", "canceled", "not-placed"] as OrderStatus[]).map((status, i) => record({ id: `${i}`, status, amountUsd: 10 ** (i % 3) + i, filledShares: i === 3 ? 1 : 0 })),
  record({ id: "half", shares: 4, filledShares: 1, amountUsd: 80 }), record({ id: "partly", status: "canceled", filledShares: 0.5, amountUsd: 7 }), record({ id: "yesterday", placedAt: T - 864e5, amountUsd: 33, type: "LIMIT", duration: "GTC", message: "x" }),
  record({ id: "late", placedAt: Date.parse("2026-12-16T04:59:00Z"), amountUsd: 0.1 }), record({ id: "tomorrow", placedAt: Date.parse("2026-12-16T05:01:00Z"), amountUsd: 0.2 }),
];
const held = (symbol: string, longQuantity: number, averagePrice: number | null, marketValue: number, currentDayProfitLoss: number | null, assetType = "EQUITY", description = symbol) =>
  ({ longQuantity, averagePrice, marketValue, currentDayProfitLoss, instrument: { symbol, assetType, description } });
const ACCOUNTS = [{ securitiesAccount: { currentBalances: { liquidationValue: 1000 }, positions: [
  held("VOO", 0.2, 600, 128.2, -1.5, "ETF"), held("BRK/B", 0.1, 400, 50, 0.4), held("P123", 5, null, 20, null, "FIXED_INCOME", "A BOND"), held("ZZZ", 2, 10, 30, 30), held("FUND", 1, 5, 6, 0, "EQUITY", "SOME ETF TRUST"),
] } }];
const QUOTES = { VOO: { quote: { lastPrice: 641, netChange: -7.5, tradeTime: 1797390000000, askPrice: 641.02 }, regular: { regularMarketLastPrice: 640, regularMarketTradeTime: 1797380000000 } }, "BRK/B": { quote: { lastPrice: 500, netChange: 4, tradeTime: 1, askPrice: 0 } }, NONE: { quote: { askPrice: -1 } } };
const STAMPS = ["2026-12-17T01:35", "2026-03-08T02:30", "2026-03-08T03:00", "2026-11-01T01:30", "soon", "2026-13-01T00:00", "2026-12-17", ""];

// Scheduled orders: with a saved estimate, dollars, shares at their limit, and shares at market (unknown).
const plan = (form: Record<string, string>, runAt: number, amountUsd?: number) =>
  ({ id: String(runAt), draft: parseDraft({ ...base, ...form }, runAt) as Draft, createdAt: T, ...(amountUsd == null ? {} : { amountUsd }) });
const SCHEDULED = [
  plan({ size: "1" }, T + 36e5, 1.01), plan({ size: "25" }, T + 2 * 36e5), plan({ by: "shares", size: "2", type: "LIMIT", limit: "30" }, T + 864e5),
  plan({ by: "shares", size: "3" }, T + 2 * 864e5), plan({ size: "7.5" }, T + 2 * 864e5, 7.49),
];

const recorded = JSON.parse(JSON.stringify({
  now: T,
  forms: FORMS.map(([f, runAt]) => {
    const form: Record<string, string> = Object.fromEntries(Object.entries({ ...base, ...f }).map(([k, v]) => [k, v.slice(0, 1000)])); // as reviewBuy does
    const d = parseDraft(form, runAt);
    return [form, runAt, d, typeof d === "string" ? null : { text: describeDraft(d), sizes: ASKS.map((a) => sizeOrder(d, a)), lowSizes: ASKS.map((a) => sizeOrder(d, a, a * 0.97)), orders: ASKS.map((a) => buildBuy(d, sizeOrder(d, a).shares)) }];
  }),
  asks: ASKS,
  symbols: ["VOO", "", "brk.b", "A.1"].map((s) => [s, parseSymbol(s)]),
  replies: REPLIES.map((r) => [r, readOrder(r)]),
  previews: PREVIEWS.map(([s, b]) => [s, b, readPreview(s, b), redact(b)]),
  calendars: CALENDARS.map((c) => [c, regularSession(c), regularSessionOpen(c, T)]),
  scheduled: SCHEDULED, setAside: [setAside(SCHEDULED), ...[T, T + 864e5, T + 2 * 864e5, T + 3 * 864e5].map((t) => [t, setAsideOn(SCHEDULED, t)])],
  orders: ORDERS, spent: [T, T - 864e5, T + 864e5].map((t) => [t, spentToday(ORDERS, t)]), reserved: reservedUsd(ORDERS),
  quotes: QUOTES, prices: ["VOO", "BRK.B", "NONE", "GONE"].map((s) => [s, tried(() => askPrice(QUOTES, s)), lastPrice(QUOTES, s)]),
  accounts: ACCOUNTS, rows: positionRows(parseAccounts(ACCOUNTS), parseQuotes(QUOTES)),
  stamps: STAMPS.map((s) => [s, zonedToUtc(s, ORDER_TZ)]),
}));

it("the recording for Rust is up to date", () => {
  if (process.env.UPDATE_GOLDEN || !existsSync(FILE)) writeFileSync(FILE, JSON.stringify(recorded));
  expect(recorded).toEqual(JSON.parse(readFileSync(FILE, "utf8")));
});
