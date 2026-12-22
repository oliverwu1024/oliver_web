import { describe, expect, it } from "vitest";
import { costBasis, sinceBuyPct, type Buy } from "./journal";

const buy = (o: Partial<Buy>): Buy => ({
  id: "1", date: "2026-12-01", market: "crypto", symbol: "BTC", qty: 1, price: 100, fees: 0, currency: "USD", usdRate: 1, thesis: "", createdAt: 0, ...o,
});

describe("costBasis", () => {
  it("weights by quantity, includes fees and converts at the buy's own rate", () => {
    const rows = costBasis([buy({ qty: 1, price: 100, fees: 10 }), buy({ qty: 3, price: 100, currency: "AUD", usdRate: 0.5 })], { "crypto:BTC": 130 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ qty: 4, costUsd: 260, avgUsd: 65, valueUsd: 520, pnlUsd: 260, pnlPct: 100 });
  });

  it("keeps a coin and a stock with the same ticker apart, and missing prices unknown", () => {
    const rows = costBasis([buy({ symbol: "COIN" }), buy({ symbol: "COIN", market: "stock" })], { "stock:COIN": 50 });
    expect(rows.map((r) => [r.id, r.pnlPct]).sort()).toEqual([["crypto:COIN", null], ["stock:COIN", -50]]);
  });

  it("measures one buy since purchase", () => {
    expect(sinceBuyPct(buy({ fees: 100 }), 100)).toBeCloseTo(-50);
    expect(sinceBuyPct(buy({}), undefined)).toBeNull();
  });
});

