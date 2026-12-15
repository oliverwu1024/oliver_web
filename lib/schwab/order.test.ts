import { describe, expect, it, vi } from "vitest";
import { askPrice, marketBuy, orderLimitUsd, parseOrderInput, readOrder, readPreview, regularSessionOpen, sharesFor, spentToday, type OrderRecord } from "./order";

const parse = (symbol: string, amount: string, limit = 1000, cash = 5000) => parseOrderInput({ symbol, amount }, limit, cash);

describe("order input", () => {
  it("accepts normal amounts and enforces the limit and the cash balance", () => {
    expect(parse("voo", "$5")).toEqual({ symbol: "VOO", amountUsd: 5 });
    expect(parse("BRK.B", "1,000.00")).toEqual({ symbol: "BRK.B", amountUsd: 1000 });
    expect(parse("VOO", "1000.01")).toMatch(/limit/);
    expect(parse("VOO", "60", 1000, 50)).toMatch(/cash/);
  });

  it.each([["VOO", ""], ["VOO", "-5"], ["VOO", "0.5"], ["VOO", "5e3"], ["VOO", "5.001"], ["VOO", "Infinity"], ["VOO;", "5"], ["../x", "5"], ["", "5"]])(
    "rejects %s %s", (s, a) => expect(typeof parse(s, a)).toBe("string"),
  );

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

it("only ever builds buys", () => {
  expect(marketBuy("BRK.B", 5)).toMatchObject({
    orderType: "MARKET", duration: "DAY", orderLegCollection: [{ instruction: "BUY", quantity: 5, instrument: { symbol: "BRK/B" } }],
  });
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
