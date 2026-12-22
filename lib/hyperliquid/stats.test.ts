import { describe, expect, it } from "vitest";
import { performanceOf, tradesFrom, tradeStats, type Fill } from "./stats";

let tid = 0;
/** Newest-first list of fills from [time, side, price, size, position before, closedPnl, fee]. */
const raw = (rows: [number, "B" | "A", number, number, number, number, number][], coin = "BTC"): Fill[] =>
  rows.map(([time, side, price, size, before, closedPnlUsd, feeUsd]) => ({
    id: String(++tid), coin, buy: side === "B", price, size, before, time, action: "x", closedPnlUsd, feeUsd,
  })).reverse();
const trades = (rows: Parameters<typeof raw>[0]) => tradesFrom(raw(rows));

describe("trades", () => {
  it("counts one round trip however many fills it took, after all fees", () => {
    const [t, ...rest] = trades([[1, "B", 100, 1, 0, 0, 1], [2, "B", 110, 1, 1, 0, 1], [3, "A", 120, 1.5, 2, 22.5, 2], [4, "A", 120, 0.5, 0.5, 7.5, 1]]);
    expect(rest).toEqual([]);
    expect(t).toMatchObject({ side: "long", openedAt: 1, closedAt: 4, netUsd: 25, feesUsd: 5, sizeUsd: 210 });
  });

  it("splits a flip from long to short into two trades", () => {
    const [second, first] = trades([[1, "B", 100, 1, 0, 0, 1], [2, "A", 110, 3, 1, 10, 3], [3, "B", 100, 2, -2, 20, 1]]);
    expect(first).toMatchObject({ side: "long", netUsd: 8 }); // 10 − 1 − a third of 3
    expect(second).toMatchObject({ side: "short", netUsd: 17, sizeUsd: 220 }); // 20 − two thirds of 3 − 1
  });

  it("leaves out trades that started before our history, and ones still open", () => {
    expect(trades([[1, "A", 100, 1, 1, 50, 1], [2, "B", 100, 1, 0, 0, 1]])).toEqual([]);
  });

  it("follows the position when fills share a timestamp in the wrong order", () => {
    const [t, ...rest] = trades([[1, "B", 100, 1, 0, 0, 0], [2, "A", 110, 0.6, 0.6, 6, 0], [2, "A", 110, 0.4, 1, 4, 0]]);
    expect(rest).toEqual([]);
    expect(t.netUsd).toBe(10);
  });

  it("isn't thrown off by floating point dust", () => {
    expect(trades([[1, "B", 100, 0.1, 0, 0, 0], [2, "B", 100, 0.2, 0.1, 0, 0], [3, "A", 100, 0.3, 0.30000000000000004, 0, 0]])).toHaveLength(1);
  });

  it("summarises wins, losses and coins", () => {
    const list = tradesFrom([...raw([[1, "B", 100, 1, 0, 0, 0], [2, "A", 130, 1, 1, 30, 0]]), ...raw([[3, "A", 10, 1, 0, 0, 0], [4, "B", 20, 1, -1, -10, 0]], "ETH")]);
    expect(tradeStats(list)).toMatchObject({ count: 2, winRatePct: 50, profitFactor: 3, avgWinUsd: 30, avgLossUsd: -10, netUsd: 20, byCoin: [{ coin: "BTC" }, { coin: "ETH" }] });
    expect(tradeStats([])).toMatchObject({ count: 0, winRatePct: null, profitFactor: null });
  });
});

describe("performance", () => {
  const at = (...v: number[]) => v.map((x, i): [number, number] => [i, x]);
  it("ignores deposits: adding money is not a return", () => {
    const r = performanceOf(at(100, 110, 1110, 999), at(0, 10, 10, -101));
    expect(r.returnPct).toBeCloseTo((1.1 * (1 - 111 / 1110) - 1) * 100);
    expect(r.maxDrawdownPct).toBeCloseTo(-10);
  });
  it("has no return until there is money", () => {
    expect(performanceOf(at(0, 0, 0), at(0, 0, 0))).toEqual({ returnPct: null, maxDrawdownPct: null });
  });
});
