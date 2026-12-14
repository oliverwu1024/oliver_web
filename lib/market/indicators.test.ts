import { describe, expect, it } from "vitest";
import {
  adx,
  atr,
  bollinger,
  donchian,
  drawdown,
  ema,
  fibonacci,
  last,
  macd,
  obv,
  pivotPoints,
  rsi,
  sma,
  stochastic,
  supportResistance,
  volumeProfile,
  vwap,
  wma,
} from "./indicators";
import type { Candle } from "./types";

// Wilder RSI reference data (StockCharts "RSI" ChartSchool worked example).
const RSI_CLOSES = [
  44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28,
  46.28, 46.0, 46.03, 46.41, 46.22, 45.64, 46.21, 46.25, 45.71, 46.45, 45.78, 45.35, 44.03, 44.18,
  44.22, 44.57, 43.42, 42.66, 43.13,
];
const RSI_EXPECTED = [
  70.53, 66.32, 66.55, 69.41, 66.36, 57.97, 62.93, 63.26, 56.06, 62.38, 54.71, 50.42, 39.99, 41.46,
  41.87, 45.46, 37.3, 33.08, 37.77,
];

const candles = (rows: [number, number, number, number, number?][]): Candle[] =>
  rows.map(([o, h, l, c, v = 1], i) => ({ t: i * 86400, o, h, l, c, v }));

describe("moving averages", () => {
  it("sma", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  });

  it("ema seeds with sma then smooths", () => {
    const out = ema([1, 2, 3, 4, 5], 3); // k = 0.5
    expect(out.slice(0, 2)).toEqual([null, null]);
    expect(out[2]).toBeCloseTo(2);
    expect(out[3]).toBeCloseTo(3); // 4*0.5 + 2*0.5
    expect(out[4]).toBeCloseTo(4); // 5*0.5 + 3*0.5
  });

  it("wma", () => {
    // (1*1 + 2*2 + 3*3) / 6
    expect(wma([1, 2, 3], 3)[2]).toBeCloseTo(14 / 6);
  });
});

describe("rsi", () => {
  it("matches the Wilder reference values", () => {
    const out = rsi(RSI_CLOSES, 14);
    expect(out.slice(0, 14).every((v) => v == null)).toBe(true);
    // The reference spreadsheet rounds its seed averages to 2 dp, which puts
    // its early values ~0.07 above the exact computation; the gap decays.
    RSI_EXPECTED.forEach((want, i) => expect(Math.abs(out[14 + i]! - want)).toBeLessThan(0.1));
  });

  it("is 100 on a straight rise and 50 when flat", () => {
    expect(last(rsi([1, 2, 3, 4, 5, 6], 3))).toBe(100);
    expect(last(rsi([5, 5, 5, 5, 5], 3))).toBe(50);
  });
});

describe("macd", () => {
  it("histogram is macd minus signal", () => {
    const values = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 4) * 10 + i * 0.3);
    const m = macd(values);
    const i = 59;
    expect(m.hist[i]!).toBeCloseTo(m.macd[i]! - m.signal[i]!);
    expect(m.macd[24]).toBeNull();
    expect(m.macd[25]).not.toBeNull();
  });
});

describe("bollinger", () => {
  it("uses population standard deviation", () => {
    const b = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2); // mean 5, population sd 2
    expect(b.mid[7]).toBeCloseTo(5);
    expect(b.upper[7]).toBeCloseTo(9);
    expect(b.lower[7]).toBeCloseTo(1);
    expect(b.percentB[7]).toBeCloseTo(1);
  });
});

describe("atr / adx / stochastic", () => {
  const c = candles([
    [10, 11, 9, 10],
    [10, 12, 9, 11],
    [11, 13, 10, 12],
    [12, 14, 11, 13],
    [13, 15, 12, 14],
    [14, 16, 13, 15],
  ]);

  it("atr is the Wilder average of true range", () => {
    // True ranges: 2, 3, 3, 3, 3, 3 → seed avg(2,3,3)=8/3, then (8/3*2+3)/3 …
    const a = atr(c, 3);
    expect(a[2]).toBeCloseTo(8 / 3);
    expect(a[3]).toBeCloseTo(((8 / 3) * 2 + 3) / 3);
  });

  it("adx reads strong trend with +DI above −DI in a steady uptrend", () => {
    const up = candles(Array.from({ length: 40 }, (_, i) => [10 + i, 11 + i, 9 + i, 10.5 + i]));
    const a = adx(up, 14);
    expect(last(a.plusDi)!).toBeGreaterThan(last(a.minusDi)!);
    expect(last(a.adx)!).toBeGreaterThan(50);
  });

  it("stochastic %K is 100 at the top of the range", () => {
    const s = stochastic(c, 3, 1, 1);
    expect(s.k[5]).toBeCloseTo(((15 - 11) / (16 - 11)) * 100);
  });

  it("donchian channel", () => {
    const d = donchian(c, 3);
    expect(d.upper[5]).toBe(16);
    expect(d.lower[5]).toBe(11);
    expect(d.mid[5]).toBe(13.5);
  });
});

describe("volume", () => {
  const c = candles([
    [10, 10, 10, 10, 100],
    [10, 11, 10, 11, 50],
    [11, 11, 9, 9, 30],
    [9, 9, 9, 9, 20],
  ]);

  it("obv adds on up closes and subtracts on down closes", () => {
    expect(obv(c)).toEqual([0, 50, 20, 20]);
  });

  it("vwap is the volume-weighted typical price", () => {
    // bars 2..3 typical prices: (11+9+9)/3, 9
    expect(vwap(c, 2)[3]).toBeCloseTo(((29 / 3) * 30 + 9 * 20) / 50);
  });

  it("volume profile conserves total volume", () => {
    const vp = volumeProfile(c, 4);
    expect(vp.reduce((a, b) => a + b.volume, 0)).toBeCloseTo(200);
  });
});

describe("levels", () => {
  it("pivot points", () => {
    const p = pivotPoints({ h: 12, l: 8, c: 10 });
    expect(p.p).toBe(10);
    expect(p.r1).toBe(12);
    expect(p.s1).toBe(8);
    expect(p.r2).toBe(14);
    expect(p.s2).toBe(6);
  });

  it("fibonacci retraces down from the high after an up-swing", () => {
    const c = candles([
      [100, 101, 100, 100],
      [150, 200, 150, 190],
    ]);
    const f = fibonacci(c)!;
    expect(f.upSwing).toBe(true);
    expect(f.levels.find((l) => l.ratio === 0.5)!.price).toBe(150);
    expect(f.levels.find((l) => l.ratio === 0.618)!.price).toBeCloseTo(200 - 100 * 0.618);
  });

  it("support/resistance clusters repeated swing lows", () => {
    // Oscillates between ~100 and ~120 three times, then sits at 110.
    const path = [110, 105, 100, 105, 110, 115, 120, 115, 110, 105, 101, 105, 110, 115, 119, 115, 110, 105, 100, 105, 110, 110, 110, 110, 110];
    const c = candles(path.map((p) => [p, p + 0.5, p - 0.5, p]));
    const levels = supportResistance(c, 2, 0.02);
    const support = levels.find((l) => l.kind === "support" && l.price < 102);
    const resistance = levels.find((l) => l.kind === "resistance" && l.price > 118);
    expect(support?.touches).toBeGreaterThanOrEqual(2);
    expect(resistance?.touches).toBeGreaterThanOrEqual(2);
  });

  it("drawdown from running peak", () => {
    expect(drawdown([100, 120, 90, 130])).toEqual([0, 0, -25, 0]);
  });
});
