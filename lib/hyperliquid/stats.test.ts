import { describe, expect, it } from "vitest";
import { fundingTotal, parseFills, parsePortfolio, parsePositions, performanceOf, tradesFrom, tradeStats } from "./stats";

let tid = 0;
/** Newest-first list of raw fills from [time, side, price, size, position before, closedPnl, fee]. */
const raw = (rows: [number, "B" | "A", number, number, number, number, number][], coin = "BTC") =>
  rows.map(([time, side, px, sz, startPosition, closedPnl, fee]) => ({
    coin, time, side, px: String(px), sz: String(sz), startPosition: String(startPosition), closedPnl: String(closedPnl), fee: String(fee), feeToken: "USDC", dir: "x", tid: ++tid,
  })).reverse();
const trades = (rows: Parameters<typeof raw>[0]) => tradesFrom(parseFills(raw(rows)));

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
    const list = tradesFrom(parseFills([...raw([[1, "B", 100, 1, 0, 0, 0], [2, "A", 130, 1, 1, 30, 0]]), ...raw([[3, "A", 10, 1, 0, 0, 0], [4, "B", 20, 1, -1, -10, 0]], "ETH")]));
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
  it("reads all four periods and refuses a broken reply", () => {
    const p = { accountValueHistory: [[1, "0.0"], [2, "50"]], pnlHistory: [[1, "5"], [2, "8"]], vlm: "9.5" };
    const body = ["day", "week", "month", "allTime", "perpDay"].map((k) => [k, p]);
    expect(parsePortfolio(body).week).toMatchObject({ pnlUsd: 3, volumeUsd: 9.5 });
    expect(() => parsePortfolio([])).toThrow();
    expect(() => parsePortfolio(body.map(([k]) => [k, { ...p, vlm: "NaN" }]))).toThrow();
  });
});

it("reads a short position and shows funding from your side", () => {
  const position = {
    coin: "ETH", szi: "-2", entryPx: "1400", positionValue: "2700", unrealizedPnl: "100", returnOnEquity: "0.5", liquidationPx: null,
    leverage: { type: "cross", value: 10 }, cumFunding: { sinceOpen: "-3.5" },
  };
  expect(parsePositions({ assetPositions: [{ position }] })).toEqual([
    { coin: "ETH", side: "short", size: 2, entryUsd: 1400, markUsd: 1350, valueUsd: 2700, pnlUsd: 100, roePct: 50, leverage: 10, liquidationUsd: null, fundingUsd: 3.5 },
  ]);
  expect(fundingTotal([{ delta: { usdc: "-2" } }, { delta: { usdc: "0.5" } }])).toBe(-1.5);
});
