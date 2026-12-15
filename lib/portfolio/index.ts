import "server-only";
import { getConfig } from "./config";
import { getDemoPortfolio } from "./demo";
import { getDefi } from "./defi";
import { getZerionHistory, getZerionHoldings } from "./zerion";
import { getBtcBalance } from "./bitcoin";
import { botWallet, loadBotSnapshot } from "@/lib/hyperliquid/load";
import { keepGood, lastGood } from "./last-good";
import { getSolanaHoldings } from "./solana";
import { getBtcPrice, getBtcPriceHistory } from "./prices";
import { BOT_SYMBOL } from "./types";
import type { Holding, Portfolio, Range, SeriesPoint, SourceStatus } from "./types";

// Built locally from the xpub, so no upstream icon — use CoinGecko's (allowlisted in the icon proxy).
const BTC_ICON = "https://assets.coingecko.com/coins/images/1/small/bitcoin.png";

const BOT_SOURCE = "Hyperliquid";
const HYPERLIQUID_ICON = "https://coin-images.coingecko.com/asset_platforms/images/243/small/hyperliquid.png";

interface SourceResult {
  holdings: Holding[];
  history: SeriesPoint[];
  /** When the DeFi part was read, if it is from earlier. */
  defiFrom?: number;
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
  // Zerion tasks run one at a time (free-plan rate limits); others in parallel.
  type Task = { id: string; label: string; run: () => Promise<SourceResult>; sequential?: boolean };
  const tasks: Task[] = [];

  if (cfg.zerionKey) {
    const key = cfg.zerionKey;
    for (const w of cfg.evmWallets) {
      tasks.push({
        id: `evm:${w.label}`,
        label: w.label,
        sequential: true,
        run: async () => {
          const coins = await getZerionHoldings(w, key, "only_simple");
          const defi = await getDefi(w, key);
          const history = withHistory
            ? await getZerionHistory(w, key, range).catch(() => [])
            : [];
          return { holdings: [...coins, ...defi.holdings.map((h) => ({ ...h }))], history, defiFrom: defi.from };
        },
      });
    }
  }

  for (const w of cfg.solanaWallets) {
    tasks.push({
      id: `solana:${w.label}`,
      label: w.label,
      run: async () => ({ holdings: await getSolanaHoldings(w), history: [] }),
    });
  }

  if (cfg.btcWallets.length > 0) {
    const label = cfg.btcWallets.map((w) => w.label).join(", ");
    tasks.push({
      id: `bitcoin:${label}`,
      label,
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
            iconUrl: BTC_ICON,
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

  // Money on Hyperliquid's own exchange, which the wallet sources don't cover.
  const bot = botWallet();
  if (bot) {
    tasks.push({
      id: "bot",
      label: BOT_SOURCE,
      run: async () => {
        const s = await loadBotSnapshot();
        if (!s || s.accountUsd <= 0) return { holdings: [], history: [] };
        const change = s.performance.day.pnlUsd;
        const holding: Holding = {
          id: "hyperliquid", symbol: BOT_SYMBOL, name: "Trading bot account", iconUrl: HYPERLIQUID_ICON, chain: "hyperliquid", walletLabel: bot.label,
          kind: "deposit", protocol: BOT_SOURCE, quantity: 1, price: s.accountUsd, value: s.accountUsd, change24hAbs: change, change24hPct: s.performance.day.returnPct,
        };
        return { holdings: [holding], history: [] };
      },
    });
  }

  const settle = (p: Promise<SourceResult>) =>
    p.then(
      (value): PromiseSettledResult<SourceResult> => ({ status: "fulfilled", value }),
      (reason): PromiseSettledResult<SourceResult> => ({ status: "rejected", reason }),
    );
  const results = new Map<Task, Promise<PromiseSettledResult<SourceResult>>>();
  for (const t of tasks) if (!t.sequential) results.set(t, settle(t.run()));
  const sequentialDone = (async () => {
    for (const t of tasks) {
      if (!t.sequential) continue;
      const r = settle(t.run());
      results.set(t, r);
      await r;
    }
  })();
  await sequentialDone;
  const settled = await Promise.all(tasks.map((t) => results.get(t)!));
  const good = new Map(settled.flatMap((r, i) => (r.status === "fulfilled" && !r.value.defiFrom && tasks[i].id !== "bot" ? [[tasks[i].id, r.value.holdings] as const] : [])));
  const failed = tasks.filter((t, i) => settled[i].status === "rejected" && t.id !== "bot").map((t) => t.id);
  const [copies] = await Promise.all([failed.length ? lastGood(failed) : null, keepGood(good)]);
  const holdings: Holding[] = [];
  const histories: SeriesPoint[][] = [];
  const sources: SourceStatus[] = settled.map((r, i) => {
    if (r.status === "fulfilled") {
      holdings.push(...r.value.holdings);
      histories.push(r.value.history);
      const from = r.value.defiFrom;
      return { label: tasks[i].label, ok: true, ...(from ? { from, part: "defi" as const } : {}) };
    }
    console.error(`[portfolio] ${tasks[i].label}: ${errMessage(r.reason)}`);
    const copy = copies?.get(tasks[i].id);
    if (copy) {
      holdings.push(...copy.holdings.map((h) => ({ ...h })));
      return { label: tasks[i].label, ok: true, message: errMessage(r.reason), from: copy.at };
    }
    return { label: tasks[i].label, ok: false, message: errMessage(r.reason) };
  });

  // If a wallet source ever starts reporting the same account, keep theirs and drop ours.
  const theirs = holdings.some((h) => h.symbol !== BOT_SYMBOL && h.walletLabel === bot?.label && (h.chain === "hyperliquid" || /hyperliquid/i.test(h.protocol ?? "")));
  if (theirs) holdings.splice(0, holdings.length, ...holdings.filter((h) => h.symbol !== BOT_SYMBOL));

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
