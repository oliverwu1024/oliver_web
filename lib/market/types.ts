// Client-safe market data types.

export interface Candle {
  /** Bar open time, unix seconds (UTC). */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export const INTERVALS = ["15m", "1h", "4h", "1d", "1w"] as const;
export type Interval = (typeof INTERVALS)[number];

export const INTERVAL_SECONDS: Record<Interval, number> = {
  "15m": 900,
  "1h": 3600,
  "4h": 4 * 3600,
  "1d": 86400,
  "1w": 7 * 86400,
};

export const INTERVAL_LABEL: Record<Interval, string> = {
  "15m": "15m",
  "1h": "1H",
  "4h": "4H",
  "1d": "1D",
  "1w": "1W",
};

/** Chart time ranges: how much history is in view. */
export const CHART_RANGES = ["1d", "1w", "1m", "3m", "6m", "ytd", "1y", "5y", "10y", "max"] as const;
export type ChartRange = (typeof CHART_RANGES)[number];

export const CHART_RANGE_LABEL: Record<ChartRange, string> = {
  "1d": "1D", "1w": "1W", "1m": "1M", "3m": "3M", "6m": "6M",
  ytd: "YTD", "1y": "1Y", "5y": "5Y", "10y": "10Y", max: "Max",
};

/** Bar size that gives a readable number of bars for each range. */
export const RANGE_INTERVAL: Record<ChartRange, Interval> = {
  "1d": "15m", "1w": "1h", "1m": "4h", "3m": "1d", "6m": "1d",
  ytd: "1d", "1y": "1d", "5y": "1w", "10y": "1w", max: "1w",
};

const RANGE_DAYS: Partial<Record<ChartRange, number>> = {
  "1d": 1, "1w": 7, "1m": 30, "3m": 91, "6m": 182, "1y": 365, "5y": 5 * 365, "10y": 10 * 365,
};

/** Unix seconds where the range starts, or null for "max". */
export function rangeStart(range: ChartRange, now = Date.now()): number | null {
  if (range === "max") return null;
  if (range === "ytd") return Date.UTC(new Date(now).getUTCFullYear(), 0, 1) / 1000;
  return Math.floor(now / 1000) - RANGE_DAYS[range]! * 86400;
}

export const MARKETS = ["crypto", "stock"] as const;
export type Market = (typeof MARKETS)[number];

export function isInterval(v: unknown): v is Interval {
  return typeof v === "string" && (INTERVALS as readonly string[]).includes(v);
}

export function isChartRange(v: unknown): v is ChartRange {
  return typeof v === "string" && (CHART_RANGES as readonly string[]).includes(v);
}

export function isMarket(v: unknown): v is Market {
  return typeof v === "string" && (MARKETS as readonly string[]).includes(v);
}

/** Tickers like BTC, ETH, BRK.B, RDS-A. Anything else is rejected before any fetch. */
export function normalizeSymbol(raw: string): string | null {
  const s = decodeURIComponent(raw).trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9.\-]{0,14}$/.test(s) ? s : null;
}
