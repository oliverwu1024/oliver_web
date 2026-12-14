// Client-safe bar aggregation.
import type { Candle } from "./types";

/** Merge consecutive bars into buckets of `seconds`, aligned to `offset` (seconds). */
export function aggregate(candles: Candle[], seconds: number, offset = 0): Candle[] {
  const out: Candle[] = [];
  for (const c of candles) {
    const bucket = Math.floor((c.t - offset) / seconds) * seconds + offset;
    const cur = out[out.length - 1];
    if (cur && cur.t === bucket) {
      cur.h = Math.max(cur.h, c.h);
      cur.l = Math.min(cur.l, c.l);
      cur.c = c.c;
      cur.v += c.v;
    } else {
      out.push({ ...c, t: bucket });
    }
  }
  return out;
}

/** Weeks start Monday 00:00 UTC (the unix epoch was a Thursday). */
export const WEEK_OFFSET = 4 * 86400;

