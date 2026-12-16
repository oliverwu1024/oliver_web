import { describe, expect, it } from "vitest";
import { axisFor } from "@/desk/axis";

const texts = (values: number[], currency = "USD") => axisFor(values, currency).ticks.map((t) => t.text);

describe("chart amounts", () => {
  it("uses the smallest round step that needs five lines or fewer", () => {
    expect(texts([95_450, 97_080])).toEqual(["$95K", "$96K", "$97K", "$98K"]);
    expect(texts([1_210_000, 1_390_000])).toEqual(["$1.20M", "$1.25M", "$1.30M", "$1.35M", "$1.40M"]);
  });

  it("keeps a tiny move small", () => {
    const { lo, hi } = axisFor([97_000, 97_050], "USD");
    expect(hi - lo).toBeGreaterThanOrEqual(97_000 * 0.02 - 1);
  });

  it("shows profit and loss around zero", () => {
    expect(texts([0, -420, 310])).toEqual(["−$500", "$0", "$500"]);
  });

  it("handles no money at all", () => {
    const a = axisFor([0, 0], "USD");
    expect(a.lo).toBe(0);
    expect(a.hi).toBeGreaterThan(0);
  });

  it("follows the display currency", () => {
    expect(texts([95_450, 97_080], "AUD")[0]).toBe("A$95K");
  });

  it("always covers the values with evenly spaced, distinct labels", () => {
    for (const size of [0.03, 1, 37, 999, 9_990, 10_020, 123_456, 999_900, 8_765_432]) {
      for (const move of [0, 0.0001, 0.013, 0.3, 4]) {
        for (const sign of [1, -1]) {
          const values = [size * sign, size * sign * (1 + move)];
          const { lo, hi, ticks } = axisFor(values, "USD");
          expect(lo).toBeLessThanOrEqual(Math.min(...values));
          expect(hi).toBeGreaterThanOrEqual(Math.max(...values));
          expect(ticks.length).toBeGreaterThanOrEqual(2);
          expect(ticks.length).toBeLessThanOrEqual(5);
          expect(new Set(ticks.map((t) => t.text)).size).toBe(ticks.length);
        }
      }
    }
  });
});
