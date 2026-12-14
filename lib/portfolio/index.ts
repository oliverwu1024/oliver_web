import "server-only";
import { getConfig } from "./config";
import { getDemoPortfolio } from "./demo";
import { getZerionHistory, getZerionHoldings } from "./zerion";
import { getBtcBalance } from "./bitcoin";
import { getBtcPrice, getBtcPriceHistory } from "./prices";
import type { Holding, Portfolio, Range, SeriesPoint, SourceStatus } from "./types";

interface SourceResult {
  holdings: Holding[];
  history: SeriesPoint[];
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : "Unknown error";
}

/**
 * Sums several time series onto one grid. The grid starts where every series
 * has data, and each series contributes its last known value at each step.
 */
function mergeSeries(series: SeriesPoint[][], steps = 150): SeriesPoint[] {
  const nonEmpty = series
    .filter((s) => s.length > 0)
    .map((s) => [...s].sort((a, b) => a.t - b.t));
  if (nonEmpty.length === 0) return [];
  const start = Math.max(...nonEmpty.map((s) => s[0].t));
  const end = Math.max(...nonEmpty.map((s) => s[s.length - 1].t));
  if (end <= start) return [];
  const out: SeriesPoint[] = [];
  const cursors = nonEmpty.map(() => 0);
  for (let i = 0; i < steps; i++) {
    const t = start + ((end - start) * i) / (steps - 1);
    let v = 0;
    nonEmpty.forEach((s, k) => {
      while (cursors[k] + 1 < s.length && s[cursors[k] + 1].t <= t) cursors[k]++;
      v += s[cursors[k]].v;
    });
    out.push({ t, v });
  }
  return out;
}

export async function getPortfolio(
  range: Range,
  opts: { history?: boolean } = {},
): Promise<Portfolio> {
  const withHistory = opts.history ?? true;
  const cfg = getConfig();
  const tasks: { label: string; run: () => Promise<SourceResult> }[] = [];

  if (cfg.zerionKey) {
    const key = cfg.zerionKey;
    for (const w of [...cfg.evmWallets, ...cfg.solanaWallets]) {
      tasks.push({
        label: w.label,
        run: async () => {
          const [holdings, history] = await Promise.all([
            getZerionHoldings(w, key),
            withHistory ? getZerionHistory(w, key, range).catch(() => []) : [],
          ]);
          return { holdings, history };
        },
      });
    }
  }

  if (cfg.btcWallets.length > 0) {
    tasks.push({
      label: cfg.btcWallets.map((w) => w.label).join(", "),
      run: async () => {
        const [balances, price, priceHistory] = await Promise.all([
          Promise.all(cfg.btcWallets.map((w) => getBtcBalance(w))),
          getBtcPrice(cfg.coingeckoKey),
          withHistory
            ? getBtcPriceHistory(range, cfg.coingeckoKey).catch(() => [])
            : [],
        ]);
        const total = balances.reduce((a, b) => a + b, 0);
        const holdings: Holding[] = cfg.btcWallets.map((w, i) => {
          const value = balances[i] * price.usd;
          const pct = price.change24hPct;
          return {
            id: `btc:${w.label}`,
            symbol: "BTC",
            name: "Bitcoin",
            chain: "bitcoin",
            walletLabel: w.label,
            kind: "wallet",
            quantity: balances[i],
            price: price.usd,
            value,
            change24hAbs: pct == null ? null : value - value / (1 + pct / 100),
            change24hPct: pct,
          };
        });
        // Approximation: current balance × historical price.
        const history = priceHistory.map((p) => ({ t: p.t, v: p.v * total }));
        return { holdings, history };
      },
    });
  }

  if (tasks.length === 0) return getDemoPortfolio(range);

  const settled = await Promise.allSettled(tasks.map((t) => t.run()));
  const holdings: Holding[] = [];
  const histories: SeriesPoint[][] = [];
  const sources: SourceStatus[] = settled.map((r, i) => {
    if (r.status === "fulfilled") {
      holdings.push(...r.value.holdings);
      histories.push(r.value.history);
      return { label: tasks[i].label, ok: true };
    }
    console.error(`[portfolio] ${tasks[i].label}: ${errMessage(r.reason)}`);
    return { label: tasks[i].label, ok: false, message: errMessage(r.reason) };
  });

  holdings.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  // Replace upstream ids (which can embed on-chain identifiers) with opaque ones
  // before anything reaches the client.
  holdings.forEach((h, i) => (h.id = `h${i}`));

  return {
    holdings,
    history: mergeSeries(histories),
    range,
    sources,
    demo: false,
    updatedAt: Date.now(),
  };
}
