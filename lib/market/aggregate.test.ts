import { describe, expect, it } from "vitest";
import { aggregate, WEEK_OFFSET } from "./aggregate";
import type { Candle } from "./types";

const day = (t: number, o: number, h: number, l: number, c: number, v = 1): Candle => ({ t, o, h, l, c, v });

describe("aggregate", () => {
  it("builds Monday-aligned weekly bars from dailies", () => {
    const start = Date.UTC(2026, 11, 9) / 1000; // Wed 9 Dec 2026
    const days = Array.from({ length: 7 }, (_, i) =>
      day(start + i * 86400, 10 + i, 12 + i, 9 + i, 11 + i),
    ); // Wed..Tue
    const weeks = aggregate(days, 7 * 86400, WEEK_OFFSET);
    expect(weeks).toHaveLength(2);
    expect(new Date(weeks[0].t * 1000).getUTCDay()).toBe(1); // Monday
    expect(new Date(weeks[1].t * 1000).toISOString().slice(0, 10)).toBe("2026-12-14");
    // First week: Wed..Sun (5 days)
    expect(weeks[0]).toMatchObject({ o: 10, h: 16, l: 9, c: 15, v: 5 });
    expect(weeks[1]).toMatchObject({ o: 15, h: 18, l: 14, c: 17, v: 2 });
  });

  it("does not mutate its input", () => {
    const days = [day(0, 1, 2, 0, 1), day(3600, 1, 5, 0, 4)];
    aggregate(days, 4 * 3600);
    expect(days[0].h).toBe(2);
  });
});
