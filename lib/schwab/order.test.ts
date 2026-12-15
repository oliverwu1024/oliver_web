import { describe, expect, it, vi } from "vitest";
import { askPrice, marketBuy, orderLimitUsd, parseOrderInput, readPreview, sharesFor } from "./order";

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
  expect(marketBuy("BRK.B", 5, "DOLLARS")).toMatchObject({
    orderType: "MARKET", duration: "DAY", orderLegCollection: [{ instruction: "BUY", quantity: 5, quantityType: "DOLLARS", instrument: { symbol: "BRK/B" } }],
  });
  expect(marketBuy("VOO", 0.01).orderLegCollection[0]).not.toHaveProperty("quantityType");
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
