import { chartSymbol } from "@/lib/market/symbols";
import { normalizeSymbol, type Market } from "@/lib/market/types";
import { CURRENCIES } from "@/lib/portfolio/cash-shared";

/** Buy journal: types, validation and cost-basis maths. Pure and client-safe. */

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

export type BuyInput = Omit<Buy, "id" | "usdRate" | "createdAt">;

export const MAX_BUYS = 1000;
export const assetId = (market: Market, symbol: string) => `${market}:${symbol}`;
export const buyCostUsd = (b: Buy) => (b.qty * b.price + b.fees) * b.usdRate;

/** A typed ticker as we store it, or null. Stablecoins aren't investments, so they're rejected. */
export function cleanSymbol(market: Market, raw: string): string | null {
  const s = raw.includes("%") ? null : normalizeSymbol(raw);
  return s && (market === "crypto" ? chartSymbol(s) : s);
}

const amount = (raw: string) => (raw.trim() ? Number(raw.replace(/[$,\s_]/g, "")) : NaN);

export function parseBuy(raw: Record<keyof BuyInput, string>, today: string): BuyInput | string {
  const market = raw.market;
  if (market !== "crypto" && market !== "stock") return "Pick crypto or stock.";
  const symbol = cleanSymbol(market, raw.symbol);
  if (!symbol) return "Enter a valid ticker, like BTC or VOO.";
  const real = /^\d{4}-\d{2}-\d{2}$/.test(raw.date) && new Date(`${raw.date}T00:00:00Z`);
  if (!real || Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== raw.date) return "Enter a valid date.";
  if (raw.date > today || raw.date < "2009-01-01") return "The date can't be in the future.";
  const qty = amount(raw.qty);
  const price = amount(raw.price);
  const fees = raw.fees.trim() ? amount(raw.fees) : 0;
  if (!(qty > 0 && qty < 1e12)) return "Enter how much you bought.";
  if (!(price > 0 && price < 1e9)) return "Enter the price you paid per unit.";
  if (!(fees >= 0 && fees < 1e9)) return "Enter valid fees, or leave them empty.";
  if (!(CURRENCIES as readonly string[]).includes(raw.currency)) return "Unsupported currency.";
  return { market, symbol, date: raw.date, qty, price, fees, currency: raw.currency, thesis: raw.thesis.trim().slice(0, 1000) };
}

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
