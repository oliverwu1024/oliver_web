import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/market/types";
import { riskReport } from "./risk";

const DAY = 86400;
const NOW = Date.UTC(2026, 11, 15) * 1; // ms
const today = Math.floor(NOW / 1000 / DAY) * DAY;

/** One candle per day ending today, closes from `f(i)` (i = 0 is the oldest). */
function daily(n: number, f: (i: number) => number): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const c = f(i);
    return { t: today - (n - 1 - i) * DAY, o: c, h: c, l: c, c, v: 1 };
  });
}

const alternating = (i: number) => (i % 2 === 0 ? 100 : 110);

describe("riskReport", () => {
  it("all cash: zero volatility, no drawdown, one effective position", () => {
    const r = riskReport([{ key: "CASH", valueUsd: 1000 }], 365, NOW);
    expect(r.volatilityPct).toBe(0);
    expect(r.maxDrawdownPct).toBe(0);
    expect(r.effectivePositions).toBeCloseTo(1);
    expect(r.top1Pct).toBeCloseTo(100);
  });

  it("concentration: top-1, top-3 and effective positions", () => {
    const r = riskReport(
      [
        { key: "A", valueUsd: 50 },
        { key: "B", valueUsd: 25 },
        { key: "C", valueUsd: 15 },
        { key: "D", valueUsd: 10 },
      ],
      365,
      NOW,
    );
    expect(r.top1Pct).toBeCloseTo(50);
    expect(r.top3Pct).toBeCloseTo(90);
    expect(r.effectivePositions).toBeCloseTo(1 / (0.25 + 0.0625 + 0.0225 + 0.01));
  });

  it("holding half in cash halves volatility", () => {
    const btc = daily(400, alternating);
    const full = riskReport([{ key: "BTC", valueUsd: 100, daily: btc }], 365, NOW);
    const half = riskReport(
      [
        { key: "BTC", valueUsd: 50, daily: btc },
        { key: "CASH", valueUsd: 50 },
      ],
      365,
      NOW,
    );
    expect(half.volatilityPct!).toBeCloseTo(full.volatilityPct! / 2, 5);
  });

  it("measures max and current drawdown of a fall and partial recovery", () => {
    // 100 → 200 over 200 days, → 100 over 100 days, → 150 over 100 days
    const f = (i: number) => (i < 200 ? 100 + i / 2 : i < 300 ? 200 - (i - 200) : 100 + (i - 300) / 2);
    const r = riskReport([{ key: "X", valueUsd: 1, daily: daily(400, f) }], 365, NOW);
    expect(r.maxDrawdownPct!).toBeCloseTo(-50, 0);
    expect(r.currentDrawdownPct!).toBeCloseTo(-25, 0);
  });

  it("perfectly co-moving assets correlate at 1, opposite ones at −1", () => {
    const a = daily(400, alternating);
    const b = daily(400, (i) => alternating(i) * 3);
    const c = daily(400, (i) => (i % 2 === 0 ? 110 : 100));
    const r = riskReport(
      [
        { key: "A", valueUsd: 3, daily: a },
        { key: "B", valueUsd: 2, daily: b },
        { key: "C", valueUsd: 1, daily: c },
      ],
      365,
      NOW,
    );
    expect(r.correlation.keys).toEqual(["A", "B", "C"]);
    expect(r.correlation.matrix[0][1]!).toBeCloseTo(1);
    expect(r.correlation.matrix[0][2]!).toBeCloseTo(-1);
  });

  it("forward-fills stock prices over weekends instead of dropping days", () => {
    const weekdays = daily(400, (i) => 100 + i).filter((c) => {
      const dow = new Date(c.t * 1000).getUTCDay();
      return dow !== 0 && dow !== 6;
    });
    const r = riskReport([{ key: "VOO", valueUsd: 1, daily: weekdays }], 365, NOW);
    expect(r.days).toBeGreaterThan(360);
  });

  it("a young asset shortens the window rather than breaking it", () => {
    const r = riskReport(
      [
        { key: "OLD", valueUsd: 1, daily: daily(400, alternating) },
        { key: "NEW", valueUsd: 1, daily: daily(60, alternating) },
      ],
      365,
      NOW,
    );
    expect(r.days).toBeGreaterThanOrEqual(58);
    expect(r.days).toBeLessThan(60);
  });
});
