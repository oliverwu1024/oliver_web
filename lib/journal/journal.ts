import type { Market } from "@/lib/market/types";

/** Buy journal: types and cost-basis maths. Pure and client-safe. */

export interface Buy {
  id: string;
  date: string; // YYYY-MM-DD
  market: Market;
  symbol: string; // ticker as charted: WETH is logged as ETH
  qty: number;
  /** Per unit, in `currency`. */
  price: number;
  fees: number;
  currency: string;
  /** USD per 1 unit of `currency` on the day of the buy. */
  usdRate: number;
  thesis: string;
  createdAt: number;
}

export const assetId = (market: Market, symbol: string) => `${market}:${symbol}`;
export const buyCostUsd = (b: Buy) => (b.qty * b.price + b.fees) * b.usdRate;

export interface CostRow {
  id: string;
  market: Market;
  symbol: string;
  qty: number;
  costUsd: number;
  avgUsd: number;
  priceUsd: number | null;
  valueUsd: number | null;
  pnlUsd: number | null;
  pnlPct: number | null;
}

/** Average cost (fees included) and unrealised P&L of the logged buys, largest cost first. */
export function costBasis(buys: Buy[], prices: Record<string, number>): CostRow[] {
  const groups = new Map<string, { market: Market; symbol: string; qty: number; costUsd: number }>();
  for (const b of buys) {
    const id = assetId(b.market, b.symbol);
    const g = groups.get(id) ?? { market: b.market, symbol: b.symbol, qty: 0, costUsd: 0 };
    g.qty += b.qty;
    g.costUsd += buyCostUsd(b);
    groups.set(id, g);
  }
  return [...groups.entries()]
    .map(([id, g]) => {
      const priceUsd = prices[id] ?? null;
      const valueUsd = priceUsd == null ? null : priceUsd * g.qty;
      const pnlUsd = valueUsd == null ? null : valueUsd - g.costUsd;
      return { id, ...g, avgUsd: g.costUsd / g.qty, priceUsd, valueUsd, pnlUsd, pnlPct: pnlUsd == null ? null : (pnlUsd / g.costUsd) * 100 };
    })
    .sort((a, b) => b.costUsd - a.costUsd);
}

/** How a single buy has done since, %, fees included. */
export function sinceBuyPct(b: Buy, priceUsd: number | null | undefined): number | null {
  return priceUsd == null ? null : ((priceUsd * b.qty) / buyCostUsd(b) - 1) * 100;
}
