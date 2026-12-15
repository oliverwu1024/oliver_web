/**
 * Buy radar: a deterministic 0–100 "dip score" per asset for a long-only
 * accumulator. Higher = price is more stretched to the downside = a better
 * moment to add. It never says "sell"; the lowest band is "wait".
 *
 * Pure and client-safe. Input: daily candles (weekly are derived from them).
 */
import { aggregate, WEEK_OFFSET } from "@/lib/market/aggregate";
import {
  adx,
  atr,
  bollinger,
  fibonacci,
  last,
  rsi,
  sma,
  supportResistance,
} from "@/lib/market/indicators";
import type { Candle } from "@/lib/market/types";

export type RadarLabel = "strong" | "accumulate" | "neutral" | "wait";

export const LABEL_TEXT: Record<RadarLabel, string> = {
  strong: "Strong buy zone",
  accumulate: "Accumulate",
  neutral: "Neutral",
  wait: "Extended — wait",
};

export interface BuyLevel {
  price: number;
  /** % below the current price (negative number). */
  distancePct: number;
  /** What put a level here, e.g. ["Support ×3", "Fib 0.618"]; more = stronger. */
  sources: string[];
}

export interface ScoreComponent {
  key: string;
  label: string;
  /** The raw reading, e.g. RSI 27.4 or −18.2 (%). */
  value: number;
  /** 0 (no dip signal) … 1 (maximum dip signal). */
  score: number;
  weight: number;
}

export type RadarFlag = "downtrend" | "capitulation-volume" | "new-listing" | "short-history";

export const FLAG_TEXT: Record<RadarFlag, string> = {
  downtrend: "Strong downtrend — scale in gradually",
  "capitulation-volume": "Heavy selling volume — possible capitulation",
  "new-listing": "Under 200 days of history",
  "short-history": "Too little history for a reliable score",
};

export interface RadarResult {
  score: number; // 0–100
  label: RadarLabel;
  price: number;
  components: ScoreComponent[];
  levels: BuyLevel[];
  flags: RadarFlag[];
  rsiDaily: number | null;
  rsiWeekly: number | null;
  vsSma200Pct: number | null;
  drawdown1yPct: number | null;
  change7dPct: number | null;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function labelFor(score: number): RadarLabel {
  if (score >= 70) return "strong";
  if (score >= 55) return "accumulate";
  if (score >= 35) return "neutral";
  return "wait";
}

/** Group nearby candidate levels (within `tol` of each other) and merge their sources. */
function mergeLevels(cands: { price: number; source: string }[], price: number, tol = 0.015): BuyLevel[] {
  const sorted = cands.filter((c) => c.price > 0 && c.price < price).sort((a, b) => b.price - a.price);
  const groups: { prices: number[]; sources: string[] }[] = [];
  for (const c of sorted) {
    const g = groups[groups.length - 1];
    const ref = g ? g.prices.reduce((a, b) => a + b, 0) / g.prices.length : null;
    if (g && ref != null && Math.abs(c.price - ref) / ref <= tol) {
      g.prices.push(c.price);
      if (!g.sources.includes(c.source)) g.sources.push(c.source);
    } else {
      groups.push({ prices: [c.price], sources: [c.source] });
    }
  }
  return groups.map((g) => {
    const p = g.prices.reduce((a, b) => a + b, 0) / g.prices.length;
    return { price: p, distancePct: ((p - price) / price) * 100, sources: g.sources };
  });
}

/**
 * Suggested limit-buy levels below price: support clusters, Fibonacci
 * retracements of the last year's swing, the lower Bollinger band and the
 * 200-day MA. Levels where several of these agree rank first; at most
 * `max` levels within `maxDepthPct` of price, returned nearest first.
 */
export function buyLevels(daily: Candle[], max = 3, maxDepthPct = 40): BuyLevel[] {
  if (daily.length < 30) return [];
  const price = daily[daily.length - 1].c;
  const closes = daily.map((c) => c.c);
  const cands: { price: number; source: string }[] = [];

  for (const lv of supportResistance(daily, 5, 0.015, 6)) {
    if (lv.kind === "support") cands.push({ price: lv.price, source: `Support ×${lv.touches}` });
  }
  const fib = fibonacci(daily, 365);
  if (fib) {
    for (const lv of fib.levels) {
      if (lv.ratio >= 0.382 && lv.ratio <= 0.786) cands.push({ price: lv.price, source: `Fib ${lv.ratio}` });
    }
  }
  const lowerBand = last(bollinger(closes, 20, 2).lower);
  if (lowerBand != null) cands.push({ price: lowerBand, source: "Lower Bollinger" });
  const s200 = last(sma(closes, 200));
  if (s200 != null) cands.push({ price: s200, source: "200-day MA" });

  return mergeLevels(cands, price)
    .filter((l) => l.distancePct >= -maxDepthPct)
    .sort((a, b) => b.sources.length - a.sources.length || b.price - a.price)
    .slice(0, max)
    .sort((a, b) => b.price - a.price);
}

/** Score an asset from its daily candles (ideally ~2+ years). */
export function radar(daily: Candle[]): RadarResult | null {
  if (daily.length < 30) return null;
  const closes = daily.map((c) => c.c);
  const price = closes[closes.length - 1];
  const weekly = aggregate(daily, 7 * 86400, WEEK_OFFSET);
  const flags: RadarFlag[] = [];
  const components: ScoreComponent[] = [];
  const add = (key: string, label: string, value: number | null, score: (v: number) => number, weight: number) => {
    if (value == null || !Number.isFinite(value)) return;
    components.push({ key, label, value, score: clamp01(score(value)), weight });
  };

  const rsiD = last(rsi(closes, 14));
  const rsiW = weekly.length >= 20 ? last(rsi(weekly.map((w) => w.c), 14)) : null;
  const s50 = last(sma(closes, 50));
  const s200 = last(sma(closes, 200));
  const vs50 = s50 ? ((price - s50) / s50) * 100 : null;
  const vs200 = s200 ? ((price - s200) / s200) * 100 : null;
  const pctB = last(bollinger(closes, 20, 2).percentB);
  const yearBars = Math.min(365, daily.length);
  const high1y = Math.max(...daily.slice(-yearBars).map((c) => c.h));
  const dd1y = high1y > 0 ? ((price - high1y) / high1y) * 100 : null;
  const atrPct = (() => {
    const a = last(atr(daily, 14));
    return a == null ? null : (a / price) * 100;
  })();
  // 7-day return measured in "expected weekly moves" (ATR × √7): −2 means an unusually hard drop.
  const ret7 = daily.length > 7 ? ((price - closes[closes.length - 8]) / closes[closes.length - 8]) * 100 : null;
  const moveZ = ret7 != null && atrPct ? ret7 / (atrPct * Math.sqrt(7)) : null;

  // Readings → 0..1 dip signal. Thresholds: where a value counts as a full-strength dip.
  add("rsiD", "Daily RSI", rsiD, (v) => (60 - v) / 40, 0.2); //          60 → 0, 20 → 1
  add("rsiW", "Weekly RSI", rsiW, (v) => (60 - v) / 35, 0.15); //       60 → 0, 25 → 1
  add("vs200", "vs 200-day MA %", vs200, (v) => -v / 30, 0.2); //       at MA → 0, 30% below → 1
  add("vs50", "vs 50-day MA %", vs50, (v) => -v / 15, 0.1); //          at MA → 0, 15% below → 1
  add("pctB", "Bollinger %B", pctB, (v) => (0.5 - v) / 0.5, 0.1); //   middle → 0, lower band → 1
  add("dd1y", "From 1y high %", dd1y, (v) => -v / 60, 0.15); //         at high → 0, 60% below → 1
  add("move7", "7-day move (ATR units)", moveZ, (v) => -v / 2, 0.1); // flat → 0, −2 → 1

  const totalW = components.reduce((a, c) => a + c.weight, 0);
  const score = totalW > 0 ? Math.round((components.reduce((a, c) => a + c.score * c.weight, 0) / totalW) * 100) : 0;

  if (daily.length < 200) flags.push(daily.length < 60 ? "short-history" : "new-listing");
  const trend = adx(daily, 14);
  const a = last(trend.adx);
  const pDi = last(trend.plusDi);
  const mDi = last(trend.minusDi);
  if (a != null && pDi != null && mDi != null && a > 30 && mDi > pDi && vs200 != null && vs200 < 0) {
    flags.push("downtrend");
  }
  if (daily.length >= 57) {
    const avg = (from: number, to: number) => daily.slice(from, to).reduce((s, c) => s + c.v, 0) / (to - from);
    const n = daily.length;
    const recent = avg(n - 7, n);
    const base = avg(n - 57, n - 7);
    if (base > 0 && recent / base > 1.5 && ret7 != null && ret7 < 0) flags.push("capitulation-volume");
  }

  return {
    score,
    label: labelFor(score),
    price,
    components,
    levels: buyLevels(daily),
    flags,
    rsiDaily: rsiD,
    rsiWeekly: rsiW,
    vsSma200Pct: vs200,
    drawdown1yPct: dd1y,
    change7dPct: ret7,
  };
}
