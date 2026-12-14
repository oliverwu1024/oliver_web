import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/market/types";
import { buyLevels, labelFor, radar } from "./radar";

const DAY = 86400;

/** Daily candles from a close path, with a small deterministic wiggle for highs/lows. */
function series(closes: number[], volume = (i: number) => 1000 + (i % 7) * 50): Candle[] {
  return closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    const wiggle = c * (0.01 + 0.005 * Math.sin(i));
    return { t: i * DAY, o, h: Math.max(o, c) + wiggle, l: Math.min(o, c) - wiggle, c, v: volume(i) };
  });
}

const rally = (n: number, from: number, to: number) =>
  Array.from({ length: n }, (_, i) => from * (to / from) ** (i / (n - 1)) * (1 + 0.02 * Math.sin(i / 3)));

describe("labelFor", () => {
  it("maps score bands", () => {
    expect(labelFor(85)).toBe("strong");
    expect(labelFor(70)).toBe("strong");
    expect(labelFor(69)).toBe("accumulate");
    expect(labelFor(55)).toBe("accumulate");
    expect(labelFor(40)).toBe("neutral");
    expect(labelFor(34)).toBe("wait");
  });
});

describe("radar", () => {
  it("needs at least 30 days", () => {
    expect(radar(series(rally(20, 100, 120)))).toBeNull();
  });

  it("scores a steady rally at the highs as 'wait'", () => {
    const r = radar(series(rally(500, 50, 200)))!;
    expect(r.score).toBeLessThan(35);
    expect(r.label).toBe("wait");
    expect(r.flags).not.toContain("downtrend");
  });

  it("scores a sharp crash after a long rally as a buy zone", () => {
    const up = rally(400, 50, 200);
    const down = rally(60, 200, 105); // −47% in two months
    const r = radar(series([...up, ...down]))!;
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(r.label).toBe("strong");
    expect(r.drawdown1yPct!).toBeLessThan(-40);
    expect(r.vsSma200Pct!).toBeLessThan(0);
  });

  it("ranks a deeper dip above a shallow one", () => {
    const up = rally(400, 50, 200);
    const shallow = radar(series([...up, ...rally(20, 200, 180)]))!;
    const deep = radar(series([...up, ...rally(40, 200, 120)]))!;
    expect(deep.score).toBeGreaterThan(shallow.score);
  });

  it("weights only the components it can compute (no 200-day MA on young assets)", () => {
    const r = radar(series(rally(120, 10, 5)))!;
    expect(r.components.find((c) => c.key === "vs200")).toBeUndefined();
    expect(r.flags).toContain("new-listing");
    expect(r.score).toBeGreaterThan(0);
  });

  it("flags a heavy-volume selloff", () => {
    const closes = [...rally(300, 50, 200), ...rally(10, 200, 150)];
    const r = radar(series(closes, (i) => (i >= closes.length - 7 ? 5000 : 1000)))!;
    expect(r.flags).toContain("capitulation-volume");
  });

  it("every component score stays within 0..1", () => {
    const r = radar(series([...rally(400, 50, 200), ...rally(60, 200, 20)]))!;
    for (const c of r.components) {
      expect(c.score).toBeGreaterThanOrEqual(0);
      expect(c.score).toBeLessThanOrEqual(1);
    }
    expect(r.score).toBeLessThanOrEqual(100);
  });
});

describe("buyLevels", () => {
  const candles = series([...rally(400, 50, 200), ...rally(30, 200, 160)]);
  const price = candles[candles.length - 1].c;
  const levels = buyLevels(candles);

  it("returns up to 3 levels, all below price, nearest first, within 40%", () => {
    expect(levels.length).toBeGreaterThan(0);
    expect(levels.length).toBeLessThanOrEqual(3);
    levels.forEach((l, i) => {
      expect(l.price).toBeLessThan(price);
      expect(l.distancePct).toBeGreaterThanOrEqual(-40);
      if (i > 0) expect(l.price).toBeLessThan(levels[i - 1].price);
      expect(l.sources.length).toBeGreaterThan(0);
    });
  });
});
