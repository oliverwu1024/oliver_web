/**
 * Technical indicators as pure functions. Client-safe (used by the chart and
 * by server-side analysis alike).
 *
 * Conventions: every series output has the same length as its input and is
 * aligned index-for-index with it; `null` marks warm-up bars where the
 * indicator is not yet defined.
 */
import type { Candle } from "./types";

export type Series = (number | null)[];

const closes = (c: Candle[]) => c.map((x) => x.c);

// ---------------------------------------------------------------------------
// Moving averages
// ---------------------------------------------------------------------------

export function sma(values: Series, n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  let sum = 0;
  let count = 0; // consecutive non-null values in the window
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) {
      sum = 0;
      count = 0;
      continue;
    }
    sum += v;
    count++;
    if (count > n) {
      sum -= values[i - n] as number;
      count = n;
    }
    if (count === n) out[i] = sum / n;
  }
  return out;
}

/** EMA seeded with the SMA of the first `n` defined values. */
export function ema(values: Series, n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  const k = 2 / (n + 1);
  let prev: number | null = null;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (prev == null) {
      seedSum += v;
      seedCount++;
      if (seedCount === n) {
        prev = seedSum / n;
        out[i] = prev;
      }
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function wma(values: Series, n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  const denom = (n * (n + 1)) / 2;
  for (let i = n - 1; i < values.length; i++) {
    let s = 0;
    let ok = true;
    for (let j = 0; j < n; j++) {
      const v = values[i - j];
      if (v == null) {
        ok = false;
        break;
      }
      s += v * (n - j);
    }
    if (ok) out[i] = s / denom;
  }
  return out;
}

/** Wilder's smoothing (RMA), seeded with a simple average. */
function rma(values: Series, n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  let prev: number | null = null;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (prev == null) {
      seedSum += v;
      seedCount++;
      if (seedCount === n) {
        prev = seedSum / n;
        out[i] = prev;
      }
      continue;
    }
    prev = (prev * (n - 1) + v) / n;
    out[i] = prev;
  }
  return out;
}

function stdev(values: Series, n: number): Series {
  const mean = sma(values, n);
  return values.map((_, i) => {
    const m = mean[i];
    if (m == null) return null;
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += ((values[j] as number) - m) ** 2;
    return Math.sqrt(s / n); // population SD, as Bollinger defined it
  });
}

function rollingMax(values: number[], n: number): Series {
  return values.map((_, i) => (i < n - 1 ? null : Math.max(...values.slice(i - n + 1, i + 1))));
}

function rollingMin(values: number[], n: number): Series {
  return values.map((_, i) => (i < n - 1 ? null : Math.min(...values.slice(i - n + 1, i + 1))));
}

// ---------------------------------------------------------------------------
// Oscillators
// ---------------------------------------------------------------------------

/** Wilder's RSI. */
export function rsi(values: Series, n = 14): Series {
  const gains: Series = values.map((v, i) => {
    const p = values[i - 1];
    return i === 0 || v == null || p == null ? null : Math.max(v - p, 0);
  });
  const losses: Series = values.map((v, i) => {
    const p = values[i - 1];
    return i === 0 || v == null || p == null ? null : Math.max(p - v, 0);
  });
  const ag = rma(gains, n);
  const al = rma(losses, n);
  return values.map((_, i) => {
    const g = ag[i];
    const l = al[i];
    if (g == null || l == null) return null;
    if (l === 0) return g === 0 ? 50 : 100;
    return 100 - 100 / (1 + g / l);
  });
}

export function macd(values: Series, fast = 12, slow = 26, signal = 9) {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line: Series = values.map((_, i) => (f[i] != null && s[i] != null ? f[i]! - s[i]! : null));
  const sig = ema(line, signal);
  const hist: Series = line.map((v, i) => (v != null && sig[i] != null ? v - sig[i]! : null));
  return { macd: line, signal: sig, hist };
}

/** Slow stochastic: %K smoothed over `smooth`, %D = SMA(%K, d). */
export function stochastic(c: Candle[], n = 14, smooth = 3, d = 3) {
  const hh = rollingMax(c.map((x) => x.h), n);
  const ll = rollingMin(c.map((x) => x.l), n);
  const raw: Series = c.map((x, i) => {
    if (hh[i] == null || ll[i] == null) return null;
    const range = hh[i]! - ll[i]!;
    return range === 0 ? 50 : ((x.c - ll[i]!) / range) * 100;
  });
  const k = smooth > 1 ? sma(raw, smooth) : raw;
  return { k, d: sma(k, d) };
}

export function stochRsi(values: Series, rsiLen = 14, stochLen = 14, kLen = 3, dLen = 3) {
  const r = rsi(values, rsiLen);
  const raw: Series = r.map((v, i) => {
    if (v == null || i < stochLen - 1) return null;
    const win = r.slice(i - stochLen + 1, i + 1);
    if (win.some((x) => x == null)) return null;
    const hi = Math.max(...(win as number[]));
    const lo = Math.min(...(win as number[]));
    return hi === lo ? 50 : ((v - lo) / (hi - lo)) * 100;
  });
  const k = sma(raw, kLen);
  return { k, d: sma(k, dLen) };
}

// ---------------------------------------------------------------------------
// Volatility / bands
// ---------------------------------------------------------------------------

export function bollinger(values: Series, n = 20, mult = 2) {
  const mid = sma(values, n);
  const sd = stdev(values, n);
  const upper: Series = mid.map((m, i) => (m == null ? null : m + mult * sd[i]!));
  const lower: Series = mid.map((m, i) => (m == null ? null : m - mult * sd[i]!));
  const percentB: Series = values.map((v, i) => {
    if (v == null || upper[i] == null) return null;
    const w = upper[i]! - lower[i]!;
    return w === 0 ? 0.5 : (v - lower[i]!) / w;
  });
  return { mid, upper, lower, percentB };
}

export function trueRange(c: Candle[]): number[] {
  return c.map((x, i) =>
    i === 0
      ? x.h - x.l
      : Math.max(x.h - x.l, Math.abs(x.h - c[i - 1].c), Math.abs(x.l - c[i - 1].c)),
  );
}

/** Wilder's ATR. */
export function atr(c: Candle[], n = 14): Series {
  return rma(trueRange(c), n);
}

export function keltner(c: Candle[], n = 20, atrLen = 10, mult = 2) {
  const mid = ema(closes(c), n);
  const a = atr(c, atrLen);
  return {
    mid,
    upper: mid.map((m, i) => (m == null || a[i] == null ? null : m + mult * a[i]!)),
    lower: mid.map((m, i) => (m == null || a[i] == null ? null : m - mult * a[i]!)),
  };
}

export function donchian(c: Candle[], n = 20) {
  const upper = rollingMax(c.map((x) => x.h), n);
  const lower = rollingMin(c.map((x) => x.l), n);
  return {
    upper,
    lower,
    mid: upper.map((u, i) => (u == null ? null : (u + lower[i]!) / 2)),
  };
}

// ---------------------------------------------------------------------------
// Trend
// ---------------------------------------------------------------------------

/** Wilder's ADX with +DI / −DI. */
export function adx(c: Candle[], n = 14) {
  const plusDm: Series = c.map((x, i) => {
    if (i === 0) return null;
    const up = x.h - c[i - 1].h;
    const down = c[i - 1].l - x.l;
    return up > down && up > 0 ? up : 0;
  });
  const minusDm: Series = c.map((x, i) => {
    if (i === 0) return null;
    const up = x.h - c[i - 1].h;
    const down = c[i - 1].l - x.l;
    return down > up && down > 0 ? down : 0;
  });
  const tr: Series = trueRange(c).map((v, i) => (i === 0 ? null : v));
  const trS = rma(tr, n);
  const pS = rma(plusDm, n);
  const mS = rma(minusDm, n);
  const plusDi: Series = trS.map((t, i) => (t == null || t === 0 ? null : (100 * pS[i]!) / t));
  const minusDi: Series = trS.map((t, i) => (t == null || t === 0 ? null : (100 * mS[i]!) / t));
  const dx: Series = plusDi.map((p, i) => {
    const m = minusDi[i];
    if (p == null || m == null) return null;
    return p + m === 0 ? 0 : (100 * Math.abs(p - m)) / (p + m);
  });
  return { adx: rma(dx, n), plusDi, minusDi };
}

export interface Ichimoku {
  tenkan: Series;
  kijun: Series;
  /** Plotted `displacement` bars ahead of the bar they are computed on. */
  senkouA: Series;
  senkouB: Series;
  /** Plotted `displacement` bars behind (it is simply the close). */
  chikou: Series;
  displacement: number;
}

export function ichimoku(c: Candle[], conv = 9, base = 26, spanB = 52, displacement = 26): Ichimoku {
  const mid = (n: number) => {
    const hh = rollingMax(c.map((x) => x.h), n);
    const ll = rollingMin(c.map((x) => x.l), n);
    return hh.map((h, i) => (h == null ? null : (h + ll[i]!) / 2));
  };
  const tenkan = mid(conv);
  const kijun = mid(base);
  return {
    tenkan,
    kijun,
    senkouA: tenkan.map((t, i) => (t == null || kijun[i] == null ? null : (t + kijun[i]!) / 2)),
    senkouB: mid(spanB),
    chikou: closes(c),
    displacement,
  };
}

// ---------------------------------------------------------------------------
// Volume
// ---------------------------------------------------------------------------

export function obv(c: Candle[]): number[] {
  const out: number[] = [];
  let acc = 0;
  c.forEach((x, i) => {
    if (i > 0) {
      if (x.c > c[i - 1].c) acc += x.v;
      else if (x.c < c[i - 1].c) acc -= x.v;
    }
    out.push(acc);
  });
  return out;
}

/** Rolling VWAP over `n` bars, using the typical price (H+L+C)/3. */
export function vwap(c: Candle[], n = 20): Series {
  return c.map((_, i) => {
    if (i < n - 1) return null;
    let pv = 0;
    let vol = 0;
    for (let j = i - n + 1; j <= i; j++) {
      const tp = (c[j].h + c[j].l + c[j].c) / 3;
      pv += tp * c[j].v;
      vol += c[j].v;
    }
    return vol === 0 ? null : pv / vol;
  });
}

export interface VolumeBin {
  low: number;
  high: number;
  volume: number;
}

/** Volume by price over the given candles, spreading each bar's volume across its range. */
export function volumeProfile(c: Candle[], bins = 24): VolumeBin[] {
  if (c.length === 0) return [];
  const lo = Math.min(...c.map((x) => x.l));
  const hi = Math.max(...c.map((x) => x.h));
  if (hi <= lo) return [{ low: lo, high: hi, volume: c.reduce((a, x) => a + x.v, 0) }];
  const size = (hi - lo) / bins;
  const out: VolumeBin[] = Array.from({ length: bins }, (_, i) => ({
    low: lo + i * size,
    high: lo + (i + 1) * size,
    volume: 0,
  }));
  for (const x of c) {
    const first = Math.min(bins - 1, Math.floor((x.l - lo) / size));
    const last = Math.min(bins - 1, Math.floor((x.h - lo) / size));
    const share = x.v / (last - first + 1);
    for (let b = first; b <= last; b++) out[b].volume += share;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------

/** Classic floor pivots from one completed bar (e.g. last week for daily trading). */
export function pivotPoints(bar: Pick<Candle, "h" | "l" | "c">) {
  const p = (bar.h + bar.l + bar.c) / 3;
  const range = bar.h - bar.l;
  return {
    p,
    r1: 2 * p - bar.l,
    s1: 2 * p - bar.h,
    r2: p + range,
    s2: p - range,
    r3: bar.h + 2 * (p - bar.l),
    s3: bar.l - 2 * (bar.h - p),
  };
}

export const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;

/**
 * Retracement levels of the swing between the highest high and lowest low
 * of the last `lookback` bars. For an up-swing (low came first) levels are
 * measured down from the high, which is what a buyer wants: where pullbacks
 * might find support.
 */
export function fibonacci(c: Candle[], lookback = 120) {
  const win = c.slice(-lookback);
  if (win.length < 2) return null;
  let hiIdx = 0;
  let loIdx = 0;
  win.forEach((x, i) => {
    if (x.h > win[hiIdx].h) hiIdx = i;
    if (x.l < win[loIdx].l) loIdx = i;
  });
  const high = win[hiIdx].h;
  const low = win[loIdx].l;
  const upSwing = loIdx < hiIdx;
  const levels = FIB_RATIOS.map((r) => ({
    ratio: r,
    price: upSwing ? high - (high - low) * r : low + (high - low) * r,
  }));
  return { high, low, upSwing, levels };
}

export interface Level {
  price: number;
  touches: number;
  kind: "support" | "resistance";
  /** Unix seconds of the most recent swing that formed it. */
  lastT: number;
}

/**
 * Support/resistance from clustered swing points. A swing low is a bar whose
 * low is the lowest of the `k` bars either side (likewise highs). Swings
 * within `tolerance` (fraction of price) are merged; more touches = stronger.
 * Levels are classified against the latest close, and the `perSide` levels
 * nearest to it are kept on each side (what matters for the next entry),
 * returned highest price first.
 */
export function supportResistance(c: Candle[], k = 5, tolerance = 0.015, perSide = 3): Level[] {
  if (c.length < 2 * k + 1) return [];
  const swings: { price: number; t: number }[] = [];
  for (let i = k; i < c.length - k; i++) {
    const win = c.slice(i - k, i + k + 1);
    if (c[i].l === Math.min(...win.map((x) => x.l))) swings.push({ price: c[i].l, t: c[i].t });
    if (c[i].h === Math.max(...win.map((x) => x.h))) swings.push({ price: c[i].h, t: c[i].t });
  }
  swings.sort((a, b) => a.price - b.price);
  const clusters: { sum: number; n: number; lastT: number }[] = [];
  for (const s of swings) {
    const cur = clusters[clusters.length - 1];
    if (cur && Math.abs(s.price - cur.sum / cur.n) / (cur.sum / cur.n) <= tolerance) {
      cur.sum += s.price;
      cur.n++;
      cur.lastT = Math.max(cur.lastT, s.t);
    } else {
      clusters.push({ sum: s.price, n: 1, lastT: s.t });
    }
  }
  const last = c[c.length - 1].c;
  const levels: Level[] = clusters.map((cl) => {
    const price = cl.sum / cl.n;
    return {
      price,
      touches: cl.n,
      kind: price <= last ? "support" : "resistance",
      lastT: cl.lastT,
    };
  });
  const supports = levels.filter((l) => l.kind === "support").sort((a, b) => b.price - a.price).slice(0, perSide);
  const resistances = levels.filter((l) => l.kind === "resistance").sort((a, b) => a.price - b.price).slice(0, perSide);
  return [...resistances.reverse(), ...supports];
}

// ---------------------------------------------------------------------------
// Drawdown
// ---------------------------------------------------------------------------

/** Percent below the running high (0 at a new high, negative otherwise). */
export function drawdown(values: number[]): number[] {
  let peak = -Infinity;
  return values.map((v) => {
    peak = Math.max(peak, v);
    return peak > 0 ? ((v - peak) / peak) * 100 : 0;
  });
}

/** Percent the latest close sits below the highest high of the last `n` bars. */
export function drawdownFromHigh(c: Candle[], n: number): number | null {
  if (c.length === 0) return null;
  const hi = Math.max(...c.slice(-n).map((x) => x.h));
  return hi > 0 ? ((c[c.length - 1].c - hi) / hi) * 100 : null;
}

/** Last defined value of a series. */
export function last(s: Series): number | null {
  for (let i = s.length - 1; i >= 0; i--) if (s[i] != null) return s[i];
  return null;
}
