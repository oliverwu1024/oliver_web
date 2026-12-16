import "server-only";
import { getPortfolio } from "@/lib/portfolio";
import { getCachedPortfolio } from "@/lib/portfolio/cached";
import { brokerageStale, getBrokerage } from "@/lib/schwab/brokerage";
import { BOT_SYMBOL } from "@/lib/portfolio/types";
import { getCash } from "@/lib/portfolio/cash";
import { loadSnapshots } from "@/lib/portfolio/snapshots";
import { loadWatchlist } from "@/lib/journal/store";
import { getDailyCandles } from "@/lib/market/daily";
import type { StockOrder } from "@/lib/desk/stock-order";
import { POPULAR } from "@/lib/market/popular-names";
import { readEncrypted } from "@/lib/portfolio/secure-store";
import { chartSymbol, isStablecoin } from "@/lib/market/symbols";
import type { Candle, Market } from "@/lib/market/types";
import { CASH_KEY, type AllocationPosition, type Targets } from "./allocation";
import { loanPositions, type LoanPosition } from "./loans";
import { radar, type RadarResult } from "./radar";
import { riskReport, type RiskReport } from "./risk";
import { loadTargets } from "./targets-store";

/**
 * Everything the Insights page (and later the AI briefs and alerts) needs,
 * computed from live holdings + cash + daily candles. Positions are grouped
 * by the asset they track (WETH and stETH count as ETH); stablecoins and
 * cash accounts are one CASH position. Debt is reported, not netted.
 */

export interface RadarRow extends RadarResult {
  key: string;
  market: Market;
  name: string;
  iconUrl?: string;
  valueUsd: number;
  held: boolean;
  /** On the watchlist. */
  watched: boolean;
}

export interface InsightsData {
  positions: AllocationPosition[];
  radar: RadarRow[];
  radarErrors: { key: string; message: string }[];
  risk: RiskReport;
  targets: Targets;
  totalUsd: number; // gross assets incl. cash
  cashUsd: number; // cash accounts + stablecoins
  debtUsd: number; // ≤ 0
  loans: LoanPosition[];
  stables: { symbol: string; valueUsd: number; price: number | null }[];
  netWorthVsPeakPct: number | null;
  sourcesFailing: string[];
  /** Brokerage positions; null while Schwab isn't connected. */
  stocks: { symbol: string; name: string; assetType?: string; qty: number; avgUsd: number | null; valueUsd: number; dayChangeUsd: number | null }[] | null;
  /** When the Schwab login runs out, ms. */
  schwabExpires: number | null;
  demo: boolean;
}

const MIN_VALUE_USD = 10;
/** Always scored, reported in briefs and covered in news, however little of them is held. */
export const CORE_COINS = ["BTC", "ETH", "SOL", "AVAX", "HYPE"];

const KNOWN_STOCKS = new Set(POPULAR.stock.flatMap((g) => g.items.map((i) => i.symbol)));

/** Run `fn` over items with at most `limit` in flight (Coinbase allows ~10 req/s; each asset is 4 requests). */
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: "fulfilled", value: await fn(items[i]) };
      } catch (reason) {
        out[i] = { status: "rejected", reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** `maxAgeMs` lets background jobs reuse stored holdings (see cached.ts); prices are still live. */
export async function loadInsights(opts: { maxAgeMs?: number } = {}): Promise<InsightsData> {
  const [crypto, cash, targets, snapshots, watchlist, brokerage, order] = await Promise.all([
    opts.maxAgeMs ? getCachedPortfolio(opts.maxAgeMs) : getPortfolio("1d", { history: false }),
    getCash(),
    loadTargets().catch(() => ({}) as Targets),
    loadSnapshots().catch(() => []),
    loadWatchlist().catch(() => []),
    getBrokerage(),
    readEncrypted<StockOrder>("stock-order").catch(() => null),
  ]);

  const value = new Map<string, number>();
  const meta = new Map<string, { name: string; iconUrl?: string }>();
  const walletPrice = new Map<string, number>();
  const unchartable = new Set<string>(); // options, bonds, the bot account: counted, not scored
  let stables = 0;
  const stableCoins = new Map<string, InsightsData["stables"][number]>();
  let debtUsd = 0;
  for (const h of crypto.holdings) {
    if (h.kind === "loan" || h.value < 0) {
      debtUsd += Math.min(h.value, 0);
      continue;
    }
    if (isStablecoin(h.symbol)) {
      stables += h.value;
      const symbol = h.symbol.toUpperCase();
      const seen = stableCoins.get(symbol);
      stableCoins.set(symbol, { symbol, valueUsd: (seen?.valueUsd ?? 0) + h.value, price: seen?.price ?? h.price });
      continue;
    }
    if (h.symbol === BOT_SYMBOL) {
      value.set(BOT_SYMBOL, h.value);
      meta.set(BOT_SYMBOL, { name: h.name, iconUrl: h.iconUrl });
      unchartable.add(BOT_SYMBOL);
      continue;
    }
    const key = chartSymbol(h.symbol);
    if (!key) continue;
    value.set(key, (value.get(key) ?? 0) + h.value);
    // Only the asset itself: wrapped/staked versions (wstETH) trade at another price.
    if (h.symbol.toUpperCase() === key && h.price) walletPrice.set(key, h.price);
    if (h.symbol.toUpperCase() === key || !meta.has(key)) meta.set(key, { name: h.name, iconUrl: h.iconUrl });
  }
  const cashUsd = cash.totalUsd + stables + Math.max(brokerage.data?.cashUsd ?? 0, 0);
  debtUsd += Math.min(brokerage.data?.cashUsd ?? 0, 0); // margin

  // Stock positions sit next to the coins. If both use a ticker, the stock's key gets a suffix.
  const stockKey = (symbol: string) => (value.has(symbol) && !stockKeys.has(symbol) ? `${symbol}-STOCK` : symbol);
  const stockKeys = new Map<string, string>(); // key → ticker
  for (const p of brokerage.data?.positions ?? []) {
    if (p.valueUsd <= 0) continue;
    const key = stockKey(p.symbol);
    value.set(key, p.valueUsd);
    meta.set(key, { name: p.name });
    if (p.chartable) stockKeys.set(key, p.symbol);
    else unchartable.add(key);
  }

  // Coins under this are dust, or junk someone sent. Stocks were all bought on purpose, however little.
  const counts = (key: string, v: number) => v >= (stockKeys.has(key) ? 0 : MIN_VALUE_USD);
  // Score everything held, every targeted asset, and the watchlist.
  const scored = [...value.entries()].filter(([k, v]) => counts(k, v) && !unchartable.has(k)).map(([k]) => k);
  for (const k of Object.keys(targets)) if (k !== CASH_KEY && !scored.includes(k)) scored.push(k);

  // A target can outlive its holding. These say whether such a ticker was a stock.
  const soldStock = (key: string) => KNOWN_STOCKS.has(key) || !!order && [...order.companies, ...order.etfs].includes(key);
  const watched = new Set(watchlist.map((w) => `${w.market}:${w.symbol}`));
  const assets: { market: Market; key: string }[] = [
    ...new Set([...scored, ...CORE_COINS, ...watchlist.filter((w) => w.market === "crypto").map((w) => w.symbol)]),
  ].map((key) => ({ market: stockKeys.has(key) || (!value.has(key) && soldStock(key)) ? "stock" : "crypto", key }));
  const heldStocks = new Set(stockKeys.values());
  for (const w of watchlist) {
    if (w.market !== "stock" || heldStocks.has(w.symbol)) continue;
    // A targeted ticker that is also a watched stock means the stock.
    const target = assets.find((a) => a.key === w.symbol && !value.has(a.key));
    if (target) target.market = "stock";
    else assets.push({ market: "stock", key: w.symbol });
  }

  const fetched = await mapLimit(assets, 2, (a) => getDailyCandles(a.market, stockKeys.get(a.key) ?? a.key));
  const candles = new Map<string, Candle[]>();
  const radarErrors: InsightsData["radarErrors"] = [];
  const rows: RadarRow[] = [];
  const scoreByKey: [string, number][] = [];
  fetched.forEach((r, i) => {
    const { key, market } = assets[i];
    if (r.status === "rejected") {
      radarErrors.push({ key, message: r.reason instanceof Error ? r.reason.message : "No price data" });
      return;
    }
    // Two tokens can share a ticker. If the exchange's price is far from the
    // wallet's, it is a different asset and its chart would mislead.
    const held = crypto.demo || market === "stock" ? undefined : walletPrice.get(key);
    const close = r.value.candles[r.value.candles.length - 1]?.c;
    if (held && close && Math.abs(close / held - 1) > 0.25) {
      radarErrors.push({ key, message: "Exchange price doesn't match your token (probably another asset with the same ticker)" });
      return;
    }
    if (value.has(key) && (market === "crypto" || stockKeys.has(key))) candles.set(key, r.value.candles);
    const res = radar(r.value.candles);
    if (!res) {
      radarErrors.push({ key, message: "Not enough price history" });
      return;
    }
    // A watched stock can share its ticker with a coin you hold; it isn't that holding.
    const own = market === "crypto" || stockKeys.has(key);
    const v = own ? (value.get(key) ?? 0) : 0;
    const info = own ? meta.get(key) : undefined;
    const symbol = stockKeys.get(key) ?? key;
    if (own || !value.has(key)) scoreByKey.push([key, res.score]);
    rows.push({
      ...res,
      key: symbol,
      market,
      name: info?.name ?? key,
      iconUrl: info?.iconUrl,
      valueUsd: v,
      held: v > 0 && counts(key, v),
      watched: watched.has(`${market}:${symbol}`) || (market === "crypto" && CORE_COINS.includes(symbol)),
    });
  });
  rows.sort((a, b) => b.score - a.score);

  const scoreOf = new Map(scoreByKey);
  const positions: AllocationPosition[] = [...value.entries()]
    .filter(([, v]) => v > 0)
    .map(([key, v]) => ({ key, valueUsd: v, dipScore: scoreOf.get(key) ?? null }));
  if (cashUsd > 0) positions.push({ key: CASH_KEY, valueUsd: cashUsd });

  // A leveraged bot has no price history to measure; counting it as calm cash would hide risk.
  const risk = riskReport(
    positions.filter((p) => p.key !== BOT_SYMBOL).map((p) => ({ key: p.key, valueUsd: p.valueUsd, daily: candles.get(p.key) })),
  );

  const totals = snapshots.filter((s) => !s.partial).map((s) => s.total);
  const peak = totals.length ? Math.max(...totals) : null;
  const latest = totals.length ? totals[totals.length - 1] : null;

  return {
    positions,
    radar: rows,
    radarErrors,
    risk,
    targets,
    totalUsd: positions.reduce((a, p) => a + p.valueUsd, 0),
    cashUsd,
    debtUsd,
    loans: loanPositions(crypto.holdings),
    stables: [...stableCoins.values()].filter((s) => s.valueUsd >= MIN_VALUE_USD),
    netWorthVsPeakPct: peak && latest != null ? ((latest - peak) / peak) * 100 : null,
    sourcesFailing: [
      ...crypto.sources.filter((s) => !s.ok).map((s) => s.label),
      ...(brokerageStale(brokerage) ? ["Schwab"] : []),
    ],
    stocks: brokerage.data?.positions.map(({ symbol, name, assetType, qty, avgUsd, valueUsd, dayChangeUsd }) => ({ symbol, name, assetType, qty, avgUsd, valueUsd, dayChangeUsd })) ?? null,
    schwabExpires: brokerage.signInExpires,
    demo: crypto.demo,
  };
}
