import "server-only";
import { schwabCandles } from "./schwab-history";
import { MARKET_DATA_TAG } from "@/lib/portfolio/redis";
import { aggregate, WEEK_OFFSET } from "./aggregate";
import { INTERVAL_SECONDS, type Candle, type Interval, type Market } from "./types";

/**
 * OHLCV candles from free public sources.
 *
 * Crypto: Coinbase Exchange (no key, US-reachable), falling back to Kraken.
 * Stocks: Twelve Data free tier (TWELVEDATA_API_KEY) until Schwab is connected.
 * Responses are cached by Next's fetch cache and tagged so "Refresh now"
 * expires them along with the rest of the market data.
 */

export interface CandleResult {
  candles: Candle[];
  source: string;
}

const REVALIDATE: Record<Interval, number> = { "15m": 120, "1h": 300, "4h": 600, "1d": 1800, "1w": 3600 };
const TIMEOUT_MS = 10_000;

async function getJson<T>(url: string, revalidate: number, headers: HeadersInit = {}): Promise<T> {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "portfolio-dashboard", ...headers },
    next: { revalidate, tags: [MARKET_DATA_TAG] },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 120);
    throw new Error(`${new URL(url).host} responded ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  return (await res.json()) as T;
}

function dedupeSort(candles: Candle[]): Candle[] {
  const byT = new Map<number, Candle>();
  for (const c of candles) byT.set(c.t, c);
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------------------
// Coinbase Exchange — max 300 bars per request; granularities 1m…1d (no 4h/1w).
// ---------------------------------------------------------------------------

type CoinbaseRow = [number, number, number, number, number, number]; // t, low, high, open, close, vol

async function coinbase(symbol: string, interval: Interval): Promise<Candle[]> {
  const base = interval === "15m" ? 900 : interval === "1h" || interval === "4h" ? 3600 : 86400;
  // 300 bars per page: enough for the longest range at each bar size plus indicator warm-up.
  const pages = { "15m": 2, "1h": 2, "4h": 4, "1d": 4, "1w": 13 }[interval];
  const now = Math.floor(Date.now() / 1000 / base) * base + base; // unix seconds, next bar boundary
  const requests = Array.from({ length: pages }, (_, p) => {
    const end = now - p * 300 * base;
    const start = end - 300 * base;
    const url =
      `https://api.exchange.coinbase.com/products/${encodeURIComponent(symbol)}-USD/candles` +
      `?granularity=${base}&start=${new Date(start * 1000).toISOString()}&end=${new Date(end * 1000).toISOString()}`;
    return getJson<CoinbaseRow[]>(url, REVALIDATE[interval]);
  });
  // Older pages may legitimately fail for young listings; the newest must succeed.
  const settled = await Promise.allSettled(requests);
  if (settled[0].status === "rejected") throw settled[0].reason;
  const rows = settled.flatMap((s) => (s.status === "fulfilled" && Array.isArray(s.value) ? s.value : []));
  if (rows.length === 0) throw new Error(`Coinbase has no ${symbol}-USD market`);
  const candles = dedupeSort(rows.map(([t, l, h, o, c, v]) => ({ t, o, h, l, c, v })));
  if (interval === "4h") return aggregate(candles, INTERVAL_SECONDS["4h"]);
  if (interval === "1w") return aggregate(candles, INTERVAL_SECONDS["1w"], WEEK_OFFSET);
  return candles;
}

// ---------------------------------------------------------------------------
// Kraken — native 15m/1h/4h/1d/1w, up to 720 bars (weekly: ~13 years).
// ---------------------------------------------------------------------------

const KRAKEN_NAMES: Record<string, string> = { BTC: "XBT", DOGE: "XDG" };
type KrakenRow = [number, string, string, string, string, string, string, number];

async function kraken(symbol: string, interval: Interval): Promise<Candle[]> {
  const minutes = { "15m": 15, "1h": 60, "4h": 240, "1d": 1440, "1w": 10080 }[interval];
  const pair = `${KRAKEN_NAMES[symbol] ?? symbol}USD`;
  const body = await getJson<{ error: string[]; result?: Record<string, KrakenRow[] | number> }>(
    `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=${minutes}`,
    REVALIDATE[interval],
  );
  if (body.error?.length) throw new Error(`Kraken: ${body.error[0]}`);
  const rows = Object.entries(body.result ?? {}).find(([k]) => k !== "last")?.[1];
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(`Kraken has no ${pair} market`);
  return rows.map(([t, o, h, l, c, , v]) => ({ t, o: +o, h: +h, l: +l, c: +c, v: +v }));
}

// ---------------------------------------------------------------------------
// Twelve Data (stocks)
// ---------------------------------------------------------------------------

interface TwelveDataBody {
  status?: string;
  message?: string;
  values?: { datetime: string; open: string; high: string; low: string; close: string; volume?: string }[];
}

async function twelveData(symbol: string, interval: Interval): Promise<Candle[]> {
  const key = process.env.TWELVEDATA_API_KEY;
  if (!key) throw new Error("Stock charts need TWELVEDATA_API_KEY (free at twelvedata.com)");
  const tdInterval = { "15m": "15min", "1h": "1h", "4h": "4h", "1d": "1day", "1w": "1week" }[interval];
  const url =
    `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${tdInterval}&outputsize=1000&timezone=UTC&order=asc`;
  // The key goes in a header so it never appears in logged URLs.
  const body = await getJson<TwelveDataBody>(url, REVALIDATE[interval], { authorization: `apikey ${key}` }).catch(
    (e: unknown) => {
      if (e instanceof Error && / 404/.test(e.message)) throw new Error("Twelve Data doesn't know this ticker");
      if (e instanceof Error && / 429/.test(e.message)) {
        throw new Error("Twelve Data's free plan allows 8 requests a minute — try again shortly");
      }
      throw e;
    },
  );
  if (body.status === "error" || !body.values) throw new Error(`Twelve Data: ${body.message ?? "no data"}`);
  return dedupeSort(
    body.values.map((r) => ({
      // "2026-12-14" or "2026-12-14 15:30:00", already in UTC
      t: Math.floor(Date.parse(r.datetime.replace(" ", "T") + "Z") / 1000),
      o: +r.open,
      h: +r.high,
      l: +r.low,
      c: +r.close,
      v: r.volume ? +r.volume : 0,
    })),
  );
}

// ---------------------------------------------------------------------------

export async function getCandles(market: Market, symbol: string, interval: Interval): Promise<CandleResult> {
  if (market === "stock") {
    const candles = await schwabCandles(symbol, interval);
    if (candles) return { candles, source: "Schwab" };
    return { candles: await twelveData(symbol, interval), source: "Twelve Data" };
  }
  // Weekly bars: Kraken has native weeklies back to ~2013 in one request; Coinbase
  // needs 13 daily pages. Everything else: Coinbase first (more listings).
  const order =
    interval === "1w"
      ? ([["Kraken", kraken], ["Coinbase", coinbase]] as const)
      : ([["Coinbase", coinbase], ["Kraken", kraken]] as const);
  // A delisted market keeps answering: Coinbase's JUP-USD died in 2023 but is
  // padded with flat zero-volume bars up to today. So judge freshness by the
  // last bar that actually traded, and treat a dead market as a failure.
  const maxAge = Math.max(3 * INTERVAL_SECONDS[interval], 7 * 86400);
  let firstError: unknown;
  for (const [source, fetcher] of order) {
    try {
      const candles = await fetcher(symbol, interval);
      const newest = candles.findLast((c) => c.v > 0)?.t ?? 0;
      if (Date.now() / 1000 - newest > maxAge) {
        throw new Error(`${source} has no recent ${symbol} trades`);
      }
      return { candles, source };
    } catch (e) {
      firstError ??= e;
      console.warn(`[candles] ${source} ${symbol} ${interval}: ${e instanceof Error ? e.message : e}`);
    }
  }
  throw firstError;
}
