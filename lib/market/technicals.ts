// Client-safe summary of where price sits technically — shown beside the
// chart now, and the raw inputs for the buy radar later.
import { atr, bollinger, drawdownFromHigh, last, rsi, sma, supportResistance } from "./indicators";
import { INTERVAL_SECONDS, type Candle, type Interval } from "./types";

export interface Technicals {
  price: number;
  changePct: number | null; // vs previous bar's close
  rsi14: number | null;
  sma50: number | null;
  sma200: number | null;
  /** % above (+) or below (−) the moving average. */
  vsSma50Pct: number | null;
  vsSma200Pct: number | null;
  percentB: number | null;
  /** ATR as % of price. */
  atrPct: number | null;
  /** % below the highest high of roughly the last year (null if < ~1y of data). */
  drawdown1yPct: number | null;
  support: number | null; // nearest support below price
  resistance: number | null; // nearest resistance above price
}

const pct = (a: number | null, b: number) => (a == null || a === 0 ? null : ((b - a) / a) * 100);

export function technicals(c: Candle[], interval: Interval): Technicals | null {
  if (c.length === 0) return null;
  const closes = c.map((x) => x.c);
  const price = closes[closes.length - 1];
  const prev = closes.length > 1 ? closes[closes.length - 2] : null;
  const s50 = last(sma(closes, 50));
  const s200 = last(sma(closes, 200));
  const a = last(atr(c, 14));
  const yearBars = Math.round((365 * 86400) / INTERVAL_SECONDS[interval]);
  const levels = supportResistance(c, interval === "1w" ? 3 : 5);
  const support = levels.filter((l) => l.kind === "support").sort((x, y) => y.price - x.price)[0];
  const resistance = levels.filter((l) => l.kind === "resistance").sort((x, y) => x.price - y.price)[0];

  return {
    price,
    changePct: prev ? ((price - prev) / prev) * 100 : null,
    rsi14: last(rsi(closes, 14)),
    sma50: s50,
    sma200: s200,
    vsSma50Pct: s50 == null ? null : pct(s50, price),
    vsSma200Pct: s200 == null ? null : pct(s200, price),
    percentB: last(bollinger(closes, 20, 2).percentB),
    atrPct: a == null ? null : (a / price) * 100,
    drawdown1yPct: c.length >= yearBars * 0.9 ? drawdownFromHigh(c, yearBars) : null,
    support: support?.price ?? null,
    resistance: resistance?.price ?? null,
  };
}
