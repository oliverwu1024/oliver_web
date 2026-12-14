/**
 * Portfolio risk from today's weights applied to the last year of daily
 * prices ("if I had held this mix for a year"). Deposits and withdrawals
 * don't distort it, unlike the net-worth history. Pure and client-safe.
 */
import type { Candle } from "@/lib/market/types";

export interface RiskPosition {
  key: string; // chart symbol, or "CASH" for cash & stablecoins
  valueUsd: number;
  /** Daily candles; omit for cash-like positions (zero return, zero volatility). */
  daily?: Candle[];
}

export interface RiskReport {
  /** Annualised volatility of the current mix, %. */
  volatilityPct: number | null;
  /** Worst peak-to-trough fall over the window, % (negative). */
  maxDrawdownPct: number | null;
  currentDrawdownPct: number | null;
  /** 1-year return of the current mix, %. */
  returnPct: number | null;
  sharpe: number | null;
  sortino: number | null;
  perAsset: { key: string; weightPct: number; volatilityPct: number | null }[];
  correlation: { keys: string[]; matrix: (number | null)[][] };
  /** Largest single position, % of portfolio. */
  top1Pct: number;
  top3Pct: number;
  /** 1 / Σw²: how many equal-sized positions this mix behaves like. */
  effectivePositions: number;
  days: number;
}

const DAY = 86400;
const RISK_FREE = 0.04; // annual, for Sharpe/Sortino
const PERIODS = 365; // crypto trades daily; stocks are forward-filled across weekends

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

function correl(a: number[], b: number[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 20) return null;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    cov += (a[i] - ma) * (b[i] - mb);
    va += (a[i] - ma) ** 2;
    vb += (b[i] - mb) ** 2;
  }
  return va === 0 || vb === 0 ? null : cov / Math.sqrt(va * vb);
}

/** Close at each UTC day on the grid, carrying the last known close forward. */
function onGrid(daily: Candle[], grid: number[]): (number | null)[] {
  const out: (number | null)[] = [];
  let j = 0;
  let lastClose: number | null = null;
  for (const d of grid) {
    while (j < daily.length && Math.floor(daily[j].t / DAY) * DAY <= d) lastClose = daily[j++].c;
    out.push(lastClose);
  }
  return out;
}

export function riskReport(positions: RiskPosition[], windowDays = 365, now = Date.now()): RiskReport {
  const live = positions.filter((p) => p.valueUsd > 0);
  const total = live.reduce((a, p) => a + p.valueUsd, 0);
  const weights = live.map((p) => (total > 0 ? p.valueUsd / total : 0));
  const sortedW = [...weights].sort((a, b) => b - a);
  const top1Pct = (sortedW[0] ?? 0) * 100;
  const top3Pct = sortedW.slice(0, 3).reduce((a, b) => a + b, 0) * 100;
  const sumSq = weights.reduce((a, w) => a + w * w, 0);

  const today = Math.floor(now / 1000 / DAY) * DAY;
  const grid = Array.from({ length: windowDays + 1 }, (_, i) => today - (windowDays - i) * DAY);

  // Daily returns per position on the shared grid (null until the asset has a price).
  const returns: (number | null)[][] = live.map((p) => {
    if (!p.daily?.length) return grid.slice(1).map(() => 0); // cash-like
    const px = onGrid(p.daily, grid);
    return grid.slice(1).map((_, i) => {
      const a = px[i];
      const b = px[i + 1];
      return a != null && b != null && a > 0 ? b / a - 1 : null;
    });
  });

  const perAsset = live.map((p, k) => {
    const rs = returns[k].filter((r): r is number => r != null);
    return {
      key: p.key,
      weightPct: weights[k] * 100,
      volatilityPct: p.daily?.length ? (rs.length > 20 ? stdev(rs) * Math.sqrt(PERIODS) * 100 : null) : 0,
    };
  });

  // Portfolio series: days on which every position has a return (young assets shorten the window).
  const portfolio: number[] = [];
  for (let i = 0; i < grid.length - 1; i++) {
    let r = 0;
    let complete = true;
    for (let k = 0; k < live.length; k++) {
      const x = returns[k][i];
      if (x == null) {
        complete = false;
        break;
      }
      r += weights[k] * x;
    }
    if (complete) portfolio.push(r);
  }

  let volatilityPct: number | null = null;
  let maxDrawdownPct: number | null = null;
  let currentDrawdownPct: number | null = null;
  let returnPct: number | null = null;
  let sharpe: number | null = null;
  let sortino: number | null = null;
  if (portfolio.length >= 30) {
    const sd = stdev(portfolio);
    const mean = portfolio.reduce((a, b) => a + b, 0) / portfolio.length;
    volatilityPct = sd * Math.sqrt(PERIODS) * 100;
    let equity = 1;
    let peak = 1;
    let mdd = 0;
    for (const r of portfolio) {
      equity *= 1 + r;
      peak = Math.max(peak, equity);
      mdd = Math.min(mdd, equity / peak - 1);
    }
    maxDrawdownPct = mdd * 100;
    currentDrawdownPct = (equity / peak - 1) * 100;
    returnPct = (equity - 1) * 100;
    const annual = mean * PERIODS;
    if (sd > 0) sharpe = (annual - RISK_FREE) / (sd * Math.sqrt(PERIODS));
    const downside = Math.sqrt(portfolio.reduce((a, r) => a + Math.min(r, 0) ** 2, 0) / portfolio.length);
    if (downside > 0) sortino = (annual - RISK_FREE) / (downside * Math.sqrt(PERIODS));
  }

  // Correlations between the largest non-cash positions.
  const top = live
    .map((p, k) => ({ p, k }))
    .filter(({ p }) => p.daily?.length)
    .sort((a, b) => b.p.valueUsd - a.p.valueUsd)
    .slice(0, 6);
  const matrix = top.map(({ k: a }) =>
    top.map(({ k: b }) => {
      if (a === b) return 1;
      const xs: number[] = [];
      const ys: number[] = [];
      returns[a].forEach((x, i) => {
        const y = returns[b][i];
        if (x != null && y != null) {
          xs.push(x);
          ys.push(y);
        }
      });
      return correl(xs, ys);
    }),
  );

  return {
    volatilityPct,
    maxDrawdownPct,
    currentDrawdownPct,
    returnPct,
    sharpe,
    sortino,
    perAsset,
    correlation: { keys: top.map(({ p }) => p.key), matrix },
    top1Pct,
    top3Pct,
    effectivePositions: sumSq > 0 ? 1 / sumSq : 0,
    days: portfolio.length,
  };
}
