import { CASH_KEY, drift } from "@/lib/analysis/allocation";
import type { InsightsData } from "@/lib/analysis/load";
import { FLAG_TEXT, LABEL_TEXT } from "@/lib/analysis/radar";
import { buyCostUsd, costBasis, sinceBuyPct, assetId, type Buy } from "@/lib/journal/journal";
import { coinOf } from "@/lib/market/symbols";
import { isEtf } from "@/lib/news/weights";
import type { BotSnapshot } from "@/lib/hyperliquid/load";
import type { Snapshot } from "@/lib/portfolio/snapshot-shared";

/**
 * The numbers Claude is allowed to talk about. Everything here is computed by
 * our own code (radar, risk, allocation); the model only writes prose around
 * it, so it never has to invent a price or an RSI. USD throughout, rounded so
 * the context stays small.
 */

const r = (v: number | null | undefined, d = 2) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

function changeSince(snaps: Snapshot[], days: number, now: number): number | null {
  const ok = snaps.filter((s) => !s.partial);
  if (ok.length < 2) return null;
  const latest = ok[ok.length - 1];
  const cutoff = now - days * 86_400_000;
  const base = [...ok].reverse().find((s) => s.t <= cutoff);
  if (!base) return null;
  // Connecting the brokerage isn't a gain: leave stocks out until both days have them.
  const worth = (s: Snapshot) => (base.stocks == null || latest.stocks == null ? s.total - (s.stocks ?? 0) : s.total);
  return worth(base) > 0 ? ((worth(latest) - worth(base)) / worth(base)) * 100 : null;
}

export interface AiContext {
  asOf: string;
  melbourneTime: string;
  demoData: boolean;
  incompleteSources: string[];
  netWorth: {
    assetsUsd: number;
    cashAndStablesUsd: number;
    defiDebtUsd: number;
    vsAllTimeHighPct: number | null;
    change1dPct: number | null;
    change7dPct: number | null;
    change30dPct: number | null;
  };
  allocation: { asset: string; valueUsd: number; weightPct: number; targetPct: number | null; driftPts: number | null }[];
  stockPositions: { symbol: string; name: string; type: "ETF" | "company"; pctOfEtfs: number | null; changeTodayPct: number | null; shares: number; avgCostUsd: number | null; valueUsd: number; pnlPct: number | null }[];
  /** One entry for each coin, whatever network it is on. */
  stablecoins: { asset: string; valueUsd: number; priceUsd: number | null }[];
  /** An automated strategy on Hyperliquid; null when there is none or it is unused. */
  tradingBot: { accountUsd: number; pnl24hUsd: number; pnl7dUsd: number; pnl30dUsd: number; return30dPct: number | null; openPositions: string[] } | null;
  defiLoans: { protocol: string; debtUsd: number; collateralUsd: number; loanToCollateralPct: number | null }[];
  radar: {
    asset: string;
    name: string;
    market: "crypto" | "stock";
    held: boolean;
    onWatchlist: boolean;
    priceUsd: number;
    dipScore: number;
    zone: string;
    rsiDaily: number | null;
    rsiWeekly: number | null;
    vs200dMaPct: number | null;
    from1yHighPct: number | null;
    change7dPct: number | null;
    suggestedBuyLevels: { priceUsd: number; belowNowPct: number; basis: string }[];
    warnings: string[];
  }[];
  journal: {
    averageCosts: { asset: string; quantity: number; avgCostUsd: number; costUsd: number; pnlPct: number | null }[];
    recentBuys: { date: string; asset: string; costUsd: number; priceUsd: number; sinceBuyPct: number | null; thesis: string }[];
  };
  risk: {
    volatility1yPct: number | null;
    maxDrawdown1yPct: number | null;
    currentDrawdownPct: number | null;
    return1yPct: number | null;
    sharpe: number | null;
    top1Pct: number;
    effectivePositions: number;
  };
  notes: string[];
}

/** The buy journal and the latest price of each asset in it. */
export interface JournalData {
  buys: Buy[];
  prices: Record<string, number>;
}

export function shapeContext(
  d: InsightsData,
  snapshots: Snapshot[],
  now = new Date(),
  journal: JournalData = { buys: [], prices: {} },
  bot: BotSnapshot | null = null,
): AiContext {
  const t = now.getTime();
  const rows = drift(d.positions, d.targets);
  const etfsUsd = (d.stocks ?? []).filter(isEtf).reduce((a, p) => a + Math.max(p.valueUsd, 0), 0);
  return {
    asOf: now.toISOString(),
    melbourneTime: now.toLocaleString("en-AU", { timeZone: "Australia/Melbourne", dateStyle: "full", timeStyle: "short" }),
    demoData: d.demo,
    incompleteSources: d.sourcesFailing,
    netWorth: {
      assetsUsd: r(d.totalUsd, 0)!,
      cashAndStablesUsd: r(d.cashUsd, 0)!,
      defiDebtUsd: r(d.debtUsd, 0)!,
      vsAllTimeHighPct: r(d.netWorthVsPeakPct, 1),
      change1dPct: r(changeSince(snapshots, 1, t), 1),
      change7dPct: r(changeSince(snapshots, 7, t), 1),
      change30dPct: r(changeSince(snapshots, 30, t), 1),
    },
    allocation: rows.map((x) => ({
      asset: x.key === CASH_KEY ? "CASH (cash accounts + stablecoins)" : x.key,
      valueUsd: r(x.valueUsd, 0)!,
      weightPct: r(x.currentPct, 1)!,
      targetPct: r(x.targetPct, 1),
      driftPts: r(x.driftPct, 1),
    })),
    stockPositions: (d.stocks ?? []).map((p) => ({
      symbol: p.symbol,
      name: p.name,
      type: isEtf(p) ? "ETF" : "company",
      pctOfEtfs: isEtf(p) && etfsUsd > 0 ? r((p.valueUsd / etfsUsd) * 100, 1) : null,
      changeTodayPct: p.dayChangeUsd != null && p.valueUsd - p.dayChangeUsd > 0 ? r((p.dayChangeUsd / (p.valueUsd - p.dayChangeUsd)) * 100, 1) : null,
      shares: r(p.qty, 4)!,
      avgCostUsd: r(p.avgUsd, 2),
      valueUsd: r(p.valueUsd, 0)!,
      pnlPct: p.avgUsd && p.qty > 0 ? r((p.valueUsd / (p.avgUsd * p.qty) - 1) * 100, 1) : null,
    })),
    stablecoins: [...new Set(d.stables.map((s) => coinOf(s.symbol)))].map((asset) => {
      const same = d.stables.filter((s) => coinOf(s.symbol) === asset);
      return { asset, valueUsd: r(same.reduce((a, s) => a + s.valueUsd, 0), 0)!, priceUsd: r(same.find((s) => s.price != null)?.price, 4) };
    }),
    tradingBot: bot && bot.accountUsd > 0 ? {
      accountUsd: r(bot.accountUsd, 0)!,
      pnl24hUsd: r(bot.performance.day.pnlUsd, 0)!,
      pnl7dUsd: r(bot.performance.week.pnlUsd, 0)!,
      pnl30dUsd: r(bot.performance.month.pnlUsd, 0)!,
      return30dPct: r(bot.performance.month.returnPct, 1),
      openPositions: bot.positions.map((p) => `${p.side} ${p.coin} ${p.leverage}x, ${r(p.valueUsd, 0)} USD`),
    } : null,
    defiLoans: d.loans.map((l) => ({
      protocol: l.protocol,
      debtUsd: r(l.debtUsd, 0)!,
      collateralUsd: r(l.collateralUsd, 0)!,
      loanToCollateralPct: r(l.ltvPct, 1),
    })),
    radar: d.radar.map((x) => ({
      asset: x.key,
      name: x.name,
      market: x.market,
      held: x.held,
      onWatchlist: x.watched,
      priceUsd: r(x.price, x.price < 1 ? 6 : 2)!,
      dipScore: Math.round(x.score),
      zone: LABEL_TEXT[x.label],
      rsiDaily: r(x.rsiDaily, 1),
      rsiWeekly: r(x.rsiWeekly, 1),
      vs200dMaPct: r(x.vsSma200Pct, 1),
      from1yHighPct: r(x.drawdown1yPct, 1),
      change7dPct: r(x.change7dPct, 1),
      suggestedBuyLevels: x.levels.map((l) => ({
        priceUsd: r(l.price, l.price < 1 ? 6 : 2)!,
        belowNowPct: r(l.distancePct, 1)!,
        basis: l.sources.join(", "),
      })),
      warnings: x.flags.map((f) => FLAG_TEXT[f]),
    })),
    journal: {
      averageCosts: costBasis(journal.buys, journal.prices).map((x) => ({
        asset: x.symbol,
        quantity: r(x.qty, 6)!,
        avgCostUsd: r(x.avgUsd, x.avgUsd < 1 ? 6 : 2)!,
        costUsd: r(x.costUsd, 0)!,
        pnlPct: r(x.pnlPct, 1),
      })),
      recentBuys: journal.buys.slice(0, 15).map((b) => ({
        date: b.date,
        asset: b.symbol,
        costUsd: r(buyCostUsd(b), 0)!,
        priceUsd: r(b.price * b.usdRate, b.price * b.usdRate < 1 ? 6 : 2)!,
        sinceBuyPct: r(sinceBuyPct(b, journal.prices[assetId(b.market, b.symbol)]), 1),
        thesis: b.thesis.slice(0, 300),
      })),
    },
    risk: {
      volatility1yPct: r(d.risk.volatilityPct, 1),
      maxDrawdown1yPct: r(d.risk.maxDrawdownPct, 1),
      currentDrawdownPct: r(d.risk.currentDrawdownPct, 1),
      return1yPct: r(d.risk.returnPct, 1),
      sharpe: r(d.risk.sharpe, 2),
      top1Pct: r(d.risk.top1Pct, 1)!,
      effectivePositions: r(d.risk.effectivePositions, 1)!,
    },
    notes: [
      "Dip score 0–100: higher = more stretched to the downside = better moment to add. It is a timing aid, not a forecast.",
      d.stocks
        ? "Stock positions come from the Schwab account. Its cash is counted in cash and stablecoins."
        : "Stock holdings are not connected, so the portfolio is crypto + cash. Stocks in the radar are on the watchlist.",
      ...(bot && bot.accountUsd > 0 ? ["The trading bot (BOT in the allocation) runs its own strategy with leverage. Report how it is doing and any real danger; don't suggest trades for it or apply the long-only rules to it."] : []),
      ...(d.stables.length ? ["Stablecoins are holdings too. Give them a line in the crypto part only when one has slipped from its dollar or there is real news about it, its issuer or stablecoin rules."] : []),
      "The journal holds only the buys the investor logged, so it may not cover everything they own.",
      ...d.radarErrors.map((e) => `No radar for ${e.key}: ${e.message}`),
    ],
  };
}
