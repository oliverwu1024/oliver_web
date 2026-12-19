import { describe, expect, it } from "vitest";
import { estimate, orderSentence, plainPrice, setAsideLine, type OrderForm } from "@/desk/order";

const f = (o: Partial<OrderForm> = {}): OrderForm => ({
  symbol: "VOO", type: "MARKET", by: "usd", size: "50", limit: "", stop: "", duration: "GTC", when: "now", runAt: "", maxPrice: "", reason: "", ...o,
});

describe("the order sentence", () => {
  const say = (o: Partial<OrderForm>, runAt: number | null = null) => orderSentence(f(o), 640, runAt);
  it("says exactly what each kind of order does", () => {
    expect(say({})).toBe("Buy $50 of VOO at the market price now. That is about 0.0781 shares.");
    expect(say({ by: "shares", size: "1" })).toBe("Buy 1 share of VOO at the market price now. That is about $640.00.");
    expect(say({ type: "LIMIT", limit: "625" })).toBe("Buy $50 of VOO when the price is $625.00 or lower. The order waits until then, or until you cancel it. That is about 0.08 shares.");
    expect(say({ type: "STOP_LIMIT", stop: "650", limit: "655", duration: "DAY" })).toBe("Buy $50 of VOO once the price rises to $650.00, paying $655.00 at most. The order ends at the close of that trading day. That is about 0.0763 shares.");
  });
  it("warns when a limit would buy straight away", () => {
    expect(say({ type: "LIMIT", limit: "660" })).toContain("above today's price, so it may buy straight away");
  });
  it("mentions the time and the cap for later", () => {
    const t = Date.UTC(2030, 0, 2, 14, 35);
    expect(say({ when: "later", maxPrice: "700" }, t)).toMatch(/market price, sent .*9:35.*New York time\..* It's skipped if the price is above \$700\.00\.$/);
    expect(say({ when: "later" })).toContain("at a time you choose");
  });
  it("asks for what is missing instead of guessing", () => {
    expect(say({ symbol: "" })).toBe("Pick something to buy.");
    expect(say({ size: "" })).toContain("How much");
    expect(say({ type: "LIMIT" })).toContain("most you'd pay");
    expect(say({ type: "STOP" })).toContain("rise to first");
  });
  it("keeps cents when there are some", () => expect(say({ size: "12.50" })).toContain("$12.50 of"));
});

it("sizes limit orders at their own price, like the server does", () => {
  expect(estimate(f({ type: "LIMIT", limit: "500" }), 640)).toMatchObject({ shares: 0.1, cost: 50 });
  expect(estimate(f({ by: "shares", size: "2" }), 640)).toMatchObject({ shares: 2, cost: 1280 });
});

it("tops up a dollar order that would round down to under Schwab's $1 minimum, like the server does", () => {
  expect(estimate(f({ size: "1" }), 103.35)).toMatchObject({ shares: 0.0097, toppedUp: true });
  expect(estimate(f({ size: "6" }), 103.35)).toMatchObject({ shares: 0.058, cost: 6, toppedUp: false });
  expect(orderSentence(f({ size: "1", symbol: "LQD" }), 103.35, null)).toContain("That is about 0.0097 shares ($1.00), just enough for Schwab's $1 minimum.");
});

it("writes prices the way someone would type them, without losing tiny ones", () => {
  expect([45000, 1.005, 0.98765, 0.00000123, 0.000000045678].map(plainPrice)).toEqual(["45000.00", "1.00", "0.9877", "0.000001230", "0.00000004568"]);
});

it("says how much cash scheduled orders hold back", () => {
  expect(setAsideLine(7, 7)).toBe("$7.00 of your cash is set aside for 7 scheduled orders, so it isn't counted in what you can spend.");
  expect(setAsideLine(1.01, 1)).toContain("for 1 scheduled order,");
});
