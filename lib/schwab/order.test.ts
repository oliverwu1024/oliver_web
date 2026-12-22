import { describe, expect, it } from "vitest";
import { askPrice, parseDraft, reservedUsd, sharesFor, sizeOrder, type Draft, type OrderRecord } from "./order";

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

});

it("rounds shares down so the cost never exceeds the amount", () => {
  expect(sharesFor(5, 641.02)).toBe(0.0078);
  expect(sharesFor(50, 25)).toBe(2);
  for (const [a, p] of [[99.99, 7.13], [5, 3.33], [1000, 641.02]]) expect(sharesFor(a, p) * p).toBeLessThanOrEqual(a + 1e-9);
});

const draft = (o: Partial<Draft>): Draft => ({ ...(parse() as Draft), ...o });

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

it("uses the ask, then the last trade, and refuses to guess", () => {
  expect(askPrice({ VOO: { quote: { askPrice: 10, lastPrice: 9 } } }, "VOO")).toBe(10);
  expect(askPrice({ VOO: { quote: { askPrice: 0, lastPrice: 9 } } }, "VOO")).toBe(9);
  expect(() => askPrice({ errors: {} }, "VOO")).toThrow();
});
