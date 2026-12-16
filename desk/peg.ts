import type { Candle } from "@/lib/market/types";

/** How well a stablecoin has kept to one dollar, from its daily bars. */
export interface Peg {
  price: number;
  /** Away from a dollar now, %. Below zero is under a dollar. */
  awayPct: number;
  zone: "Holding its dollar" | "Slightly off its dollar" | "Off its dollar";
  lowMonth: number;
  lowYear: number;
  /** Days in the last year that ended more than half a percent away. */
  daysOff: number;
  days: number;
}

export function peg(candles: Candle[]): Peg | null {
  const year = candles.slice(-365);
  const last = year.at(-1);
  if (!last) return null;
  const away = (c: number) => (c - 1) * 100;
  const low = (bars: Candle[]) => Math.min(...bars.map((c) => c.l));
  const awayPct = away(last.c);
  return {
    price: last.c,
    awayPct,
    zone: Math.abs(awayPct) < 0.2 ? "Holding its dollar" : Math.abs(awayPct) < 1 ? "Slightly off its dollar" : "Off its dollar",
    lowMonth: low(year.slice(-30)),
    lowYear: low(year),
    daysOff: year.filter((c) => Math.abs(away(c.c)) > 0.5).length,
    days: year.length,
  };
}
