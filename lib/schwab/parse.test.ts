import { describe, expect, it } from "vitest";
import { parseAccounts, parseHistory } from "./parse";

const pos = (symbol: string, o: object = {}) => ({
  longQuantity: 10, shortQuantity: 0, averagePrice: 100, marketValue: 1500, currentDayProfitLoss: 20,
  instrument: { symbol, assetType: "EQUITY", description: `${symbol} Inc` }, ...o,
});
const acct = (liquidationValue: unknown, positions?: object[]) => ({
  securitiesAccount: { accountNumber: "12345678", positions, currentBalances: { liquidationValue } },
});

describe("parseAccounts", () => {
  it("derives cash, sorts by value and never passes on account numbers", () => {
    const b = parseAccounts([acct(5000, [pos("VOO", { marketValue: 1000 }), pos("AAPL")])]);
    expect(b.positions.map((p) => p.symbol)).toEqual(["AAPL", "VOO"]);
    expect(b).toMatchObject({ totalUsd: 5000, cashUsd: 2500 });
    expect(JSON.stringify(b)).not.toContain("12345678");
  });

  it("merges the same stock across accounts with a weighted average cost", () => {
    const b = parseAccounts([acct(2000, [pos("VOO")]), acct(5000, [pos("VOO", { longQuantity: 30, averagePrice: 200, marketValue: 4500 })])]);
    expect(b.positions).toHaveLength(1);
    expect(b.positions[0]).toMatchObject({ qty: 40, avgUsd: 175, valueUsd: 6000, dayChangeUsd: 40 });
    expect(b.totalUsd).toBe(7000);
  });

  it("counts options and bonds without charting them, and normalises share classes", () => {
    const b = parseAccounts([acct(9000, [
      pos("AAPL  270115C00200000", { instrument: { symbol: "AAPL  270115C00200000", assetType: "OPTION" } }),
      pos("BRK/B"),
    ])]);
    expect(b.positions.map((p) => [p.symbol, p.chartable])).toEqual([["AAPL  270115C00200000", false], ["BRK.B", true]]);
  });

  it("handles an empty account", () => {
    expect(parseAccounts([acct(300)])).toEqual({ positions: [], totalUsd: 300, cashUsd: 300 });
  });

  it.each([[[]], [{}], [[{}]], [[acct("5000")]], [[acct(5000, [pos("VOO", { marketValue: undefined })])]], [[acct(5000, [pos("")])]]])(
    "refuses incomplete data instead of showing a wrong total (%#)", (body) => expect(() => parseAccounts(body)).toThrow(),
  );
});

it("parseHistory stamps bars at UTC midnight of the trading day", () => {
  const bar = (iso: string, close: number) => ({ datetime: Date.parse(iso), open: 1, high: 2, low: 1, close, volume: 5 });
  const c = parseHistory({ candles: [bar("2026-12-15T06:00:00Z", 2), bar("2026-07-14T05:00:00Z", 1)] });
  expect(c.map((x) => new Date(x.t * 1000).toISOString())).toEqual(["2026-07-14T00:00:00.000Z", "2026-12-15T00:00:00.000Z"]);
  expect(() => parseHistory({ candles: [], empty: true })).toThrow();
});
