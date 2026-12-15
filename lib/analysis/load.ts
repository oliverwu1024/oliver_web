import "server-only";
import { getPortfolio } from "@/lib/portfolio";
import { getCachedPortfolio } from "@/lib/portfolio/cached";
import { getCash } from "@/lib/portfolio/cash";
import { loadSnapshots } from "@/lib/portfolio/snapshots";
import { getCandles } from "@/lib/market/candles";
import { chartSymbol, isStablecoin } from "@/lib/market/symbols";
import type { Candle } from "@/lib/market/types";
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
  name: string;
  iconUrl?: string;
  valueUsd: number;
  held: boolean;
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
  demo: boolean;
}

const MIN_VALUE_USD = 10;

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
  const [crypto, cash, targets, snapshots] = await Promise.all([
    opts.maxAgeMs ? getCachedPortfolio(opts.maxAgeMs) : getPortfolio("1d", { history: false }),
    getCash(),
    loadTargets().catch(() => ({}) as Targets),
    loadSnapshots().catch(() => []),
  ]);

  const value = new Map<string, number>();
  const meta = new Map<string, { name: string; iconUrl?: string }>();
  const walletPrice = new Map<string, number>();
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
    const key = chartSymbol(h.symbol);
    if (!key) continue;
    value.set(key, (value.get(key) ?? 0) + h.value);
    // Only the asset itself: wrapped/staked versions (wstETH) trade at another price.
    if (h.symbol.toUpperCase() === key && h.price) walletPrice.set(key, h.price);
    if (h.symbol.toUpperCase() === key || !meta.has(key)) meta.set(key, { name: h.name, iconUrl: h.iconUrl });
  }
  const cashUsd = cash.totalUsd + stables;

  // Score everything held (above dust) plus every targeted asset not yet held.
  const scored = [...value.entries()].filter(([, v]) => v >= MIN_VALUE_USD).map(([k]) => k);
  for (const k of Object.keys(targets)) if (k !== CASH_KEY && !scored.includes(k)) scored.push(k);

  const fetched = await mapLimit(scored, 2, (k) => getCandles("crypto", k, "1d"));
  const candles = new Map<string, Candle[]>();
  const radarErrors: InsightsData["radarErrors"] = [];
  const rows: RadarRow[] = [];
  fetched.forEach((r, i) => {
    const key = scored[i];
    if (r.status === "rejected") {
      radarErrors.push({ key, message: r.reason instanceof Error ? r.reason.message : "No price data" });
      return;
    }
    // Two tokens can share a ticker. If the exchange's price is far from the
    // wallet's, it is a different asset and its chart would mislead.
    const held = crypto.demo ? undefined : walletPrice.get(key);
    const close = r.value.candles[r.value.candles.length - 1]?.c;
    if (held && close && Math.abs(close / held - 1) > 0.25) {
      radarErrors.push({ key, message: "Exchange price doesn't match your token (probably another asset with the same ticker)" });
      return;
    }
    candles.set(key, r.value.candles);
    const res = radar(r.value.candles);
    if (!res) {
      radarErrors.push({ key, message: "Not enough price history" });
      return;
    }
    const v = value.get(key) ?? 0;
    rows.push({ ...res, key, name: meta.get(key)?.name ?? key, iconUrl: meta.get(key)?.iconUrl, valueUsd: v, held: v >= MIN_VALUE_USD });
  });
  rows.sort((a, b) => b.score - a.score);

  const scoreOf = new Map(rows.map((r) => [r.key, r.score]));
  const positions: AllocationPosition[] = [...value.entries()]
    .filter(([, v]) => v > 0)
    .map(([key, v]) => ({ key, valueUsd: v, dipScore: scoreOf.get(key) ?? null }));
  if (cashUsd > 0) positions.push({ key: CASH_KEY, valueUsd: cashUsd });

  const risk = riskReport(
    positions.map((p) => ({ key: p.key, valueUsd: p.valueUsd, daily: candles.get(p.key) })),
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
    sourcesFailing: crypto.sources.filter((s) => !s.ok).map((s) => s.label),
    demo: crypto.demo,
  };
}
