import { describe, expect, it, vi } from "vitest";
import { askPrice, buildBuy, orderLimitUsd, parseDraft, readOrder, readPreview, regularSession, regularSessionOpen, reservedUsd, sharesFor, sizeOrder, spentToday, type Draft, type OrderRecord } from "./order";

const base = { symbol: "voo", type: "MARKET", by: "usd", size: "50" };
const parse = (o: Record<string, string> = {}, runAt: number | null = null) => parseDraft({ ...base, ...o }, runAt);

describe("order input", () => {
  it("accepts every order type, in dollars or shares", () => {
    expect(parse()).toMatchObject({ symbol: "VOO", type: "MARKET", by: "usd", size: 50, limitUsd: null, stopUsd: null, duration: "DAY" });
    expect(parse({ by: "shares", size: "0.0771" })).toMatchObject({ by: "shares", size: 0.0771 });
    expect(parse({ type: "LIMIT", limit: "$600.50", duration: "GTC" })).toMatchObject({ limitUsd: 600.5, duration: "GTC" });
    expect(parse({ type: "STOP", stop: "700" })).toMatchObject({ stopUsd: 700, limitUsd: null });
    expect(parse({ type: "STOP_LIMIT", stop: "700", limit: "705" })).toMatchObject({ stopUsd: 700, limitUsd: 705 });
    expect(parse({ duration: "GTC" })).toMatchObject({ duration: "DAY" }); // market orders never linger
  });

  it("ignores prices that don't belong to the type", () => {
    expect(parse({ limit: "1", stop: "2" })).toMatchObject({ limitUsd: null, stopUsd: null });
  });

  it("treats the highest price as optional when scheduling", () => {
    expect(parse({}, 1)).toMatchObject({ runAt: 1, maxPriceUsd: null });
    expect(parse({ maxPrice: "650" }, 1)).toMatchObject({ maxPriceUsd: 650 });
    expect(typeof parse({ maxPrice: "lots" }, 1)).toBe("string");
  });

  it.each([
    { symbol: "../x" }, { symbol: "" }, { symbol: "VOO;" }, { type: "SELL" }, { type: "TRAILING_STOP" }, { by: "euros" }, { size: "" }, { size: "-5" }, { size: "0.5" },
    { size: "5e3" }, { size: "5.001" }, { size: "Infinity" }, { by: "shares", size: "0" }, { by: "shares", size: "0.00001" }, { type: "LIMIT" },
    { type: "LIMIT", limit: "0" }, { type: "LIMIT", limit: "10.005" }, { type: "STOP" }, { type: "STOP_LIMIT", stop: "700", limit: "690" },
  ])("rejects %o", (bad) => expect(typeof parse(bad as unknown as Record<string, string>)).toBe("string"));

  it("defaults to $1,000 and treats junk settings as the default", () => {
    for (const [v, want] of [["", 1000], ["abc", 1000], ["-1", 1000], ["250", 250], ["0", 0]] as const) {
      vi.stubEnv("ORDER_MAX_USD", v);
      expect(orderLimitUsd()).toBe(want);
    }
  });
});

it("rounds shares down so the cost never exceeds the amount", () => {
  expect(sharesFor(5, 641.02)).toBe(0.0078);
  expect(sharesFor(50, 25)).toBe(2);
  for (const [a, p] of [[99.99, 7.13], [5, 3.33], [1000, 641.02]]) expect(sharesFor(a, p) * p).toBeLessThanOrEqual(a + 1e-9);
});

const draft = (o: Partial<Draft>): Draft => ({ ...(parse() as Draft), ...o });

it("builds the exact order for each type, and only ever buys", () => {
  expect(buildBuy(draft({ symbol: "BRK.B" }), 0.5)).toEqual({
    orderType: "MARKET", session: "NORMAL", duration: "DAY", orderStrategyType: "SINGLE",
    orderLegCollection: [{ instruction: "BUY", quantity: 0.5, instrument: { symbol: "BRK/B", assetType: "EQUITY" } }],
  });
  expect(buildBuy(draft({ type: "STOP_LIMIT", stopUsd: 700, limitUsd: 705.5, duration: "GTC" }), 1)).toMatchObject({
    orderType: "STOP_LIMIT", price: "705.50", stopPrice: "700.00", duration: "GOOD_TILL_CANCEL",
  });
  expect(buildBuy(draft({ type: "LIMIT", limitUsd: 0.1234 }), 1).price).toBe("0.1234");
});

it("sizes at the price the order would pay", () => {
  expect(sizeOrder(draft({ size: 50 }), 100)).toEqual({ shares: 0.5, priceUsd: 100, amountUsd: 50, toppedUp: false });
  expect(sizeOrder(draft({ size: 50, type: "LIMIT", limitUsd: 80 }), 100)).toEqual({ shares: 0.625, priceUsd: 80, amountUsd: 50, toppedUp: false });
  expect(sizeOrder(draft({ by: "shares", size: 2 }), 100)).toEqual({ shares: 2, priceUsd: 100, amountUsd: 200, toppedUp: false });
});

// Prices from Schwab previews on 2026-12-19: 0.0096 LQD and 0.0344 WQTM were refused as under $1.
it("buys just enough more to reach Schwab's $1 minimum at the lower of ask and last", () => {
  expect(sizeOrder(draft({ size: 1 }), 103.35, 103.3499)).toMatchObject({ shares: 0.0097, toppedUp: true });
  expect(sizeOrder(draft({ size: 1 }), 29, 28.42)).toMatchObject({ shares: 0.0352, toppedUp: true });
  expect(sizeOrder(draft({ size: 1 }), 100.3, 100.2984)).toMatchObject({ shares: 0.01, toppedUp: true });
  expect(sizeOrder(draft({ size: 6 }), 103.35, 103.3499)).toMatchObject({ shares: 0.058, toppedUp: false });
  expect(sizeOrder(draft({ size: 1 }), 0.5, 0.5)).toMatchObject({ shares: 2, toppedUp: false });
  expect(sizeOrder(draft({ by: "shares", size: 0.0001 }), 100, 99)).toMatchObject({ shares: 0.0001, toppedUp: false });
});

it("sets aside cash for orders still waiting, less what already filled", () => {
  const o = (status: OrderRecord["status"], filledShares = 0) => ({ status, filledShares, shares: 4, amountUsd: 100 }) as OrderRecord;
  expect(reservedUsd([o("working"), o("working", 1), o("filled", 4), o("canceled")])).toBe(175);
});

it("reads a future day's hours even though that session isn't open yet", () => {
  const body = { equity: { EQ: { isOpen: false, sessionHours: { regularMarket: [{ start: "2026-12-16T09:30:00-05:00", end: "2026-12-16T16:00:00-05:00" }] } } } };
  expect(regularSession(body)).toMatchObject({ start: Date.parse("2026-12-16T14:30:00Z"), isOpen: false });
  expect(regularSession({ equity: { equity: { isOpen: false } } })).toBeNull(); // holiday
});

it("uses the ask, then the last trade, and refuses to guess", () => {
  expect(askPrice({ VOO: { quote: { askPrice: 10, lastPrice: 9 } } }, "VOO")).toBe(10);
  expect(askPrice({ VOO: { quote: { askPrice: 0, lastPrice: 9 } } }, "VOO")).toBe(9);
  expect(() => askPrice({ errors: {} }, "VOO")).toThrow();
});

describe("readPreview", () => {
  it("accepts only a clean success", () => {
    expect(readPreview(200, { orderStrategy: { status: "NEW" }, orderValidationResult: { rejects: [] } }).verdict).toBe("accepted");
    expect(readPreview(200, { orderValidationResult: { rejects: [{ message: "No fractions" }] } })).toMatchObject({ verdict: "refused", messages: ["No fractions"] });
    expect(readPreview(400, { message: "Bad quantity", errors: ["leg 1"] })).toMatchObject({ verdict: "refused", messages: ["Bad quantity", "leg 1"] });
    for (const [s, b] of [[200, ""], [200, {}], [500, "oops"], [200, null]] as const) expect(readPreview(s, b).verdict).toBe("refused");
  });

  it("hides account details everywhere", () => {
    const r = readPreview(400, { accountNumber: 12345678, accountHash: "A".repeat(64), message: "Account 12345678 can't", deep: [{ hashValue: "x" }] });
    expect(JSON.stringify(r)).not.toMatch(/12345678|AAAA|"x"/);
  });
});

it("trades only inside Schwab's regular session", () => {
  const now = Date.parse("2026-12-15T16:00:00Z");
  const body = (isOpen: unknown, start = "2026-12-15T09:30:00-05:00", end = "2026-12-15T16:00:00-05:00") => ({
    equity: { EQ: { isOpen, sessionHours: { preMarket: [{ start: "2026-12-15T07:00:00-05:00", end: "2026-12-15T09:30:00-05:00" }], regularMarket: [{ start, end }] } } },
  });
  expect(regularSessionOpen(body(true), now)).toBe(true);
  expect(regularSessionOpen(body(true), Date.parse("2026-12-15T13:00:00Z"))).toBe(false); // pre-market
  expect(regularSessionOpen(body(true), Date.parse("2026-12-15T21:00:00Z"))).toBe(false); // just closed
  expect(regularSessionOpen(body(true, undefined, "2026-12-15T10:00:00-05:00"), now)).toBe(false); // early close
  for (const b of [body(false), body("true"), { equity: { equity: { isOpen: false } } }, {}, null]) expect(regularSessionOpen(b, now)).toBe(false);
});

it("counts today's commitments in New York time, including unclear orders but not failed ones", () => {
  const now = Date.parse("2026-12-15T16:00:00Z");
  const o = (status: OrderRecord["status"], placedAt = now, filledShares = 0) => ({ status, placedAt, filledShares, amountUsd: 100 }) as OrderRecord;
  expect(spentToday([o("filled", now, 1), o("working"), o("unknown"), o("submitting")], now)).toBe(400);
  expect(spentToday([o("rejected"), o("canceled"), o("not-placed")], now)).toBe(0);
  expect(spentToday([o("canceled", now, 0.5)], now)).toBe(100); // partly filled
  expect(spentToday([o("filled", Date.parse("2026-12-15T04:00:00Z"), 1)], now)).toBe(0); // still 14 Dec in New York
});

it("reads fills with a weighted price and ignores anything that isn't a buy", () => {
  const body = {
    orderId: 99, status: "FILLED", filledQuantity: 3, enteredTime: "2026-12-15T16:00:00+0000",
    orderLegCollection: [{ instruction: "BUY", quantity: 3, instrument: { symbol: "BRK/B" } }],
    orderActivityCollection: [{ executionLegs: [{ quantity: 1, price: 10 }] }, { executionLegs: [{ quantity: 2, price: 13 }] }],
  };
  expect(readOrder(body)).toMatchObject({ schwabId: "99", symbol: "BRK.B", status: "filled", filledShares: 3, fillPriceUsd: 12 });
  expect(readOrder({ ...body, status: "SOMETHING_NEW" })?.status).toBe("working");
  expect(readOrder({ ...body, orderLegCollection: [{ ...body.orderLegCollection[0], instruction: "SELL" }] })).toBeNull();
});
