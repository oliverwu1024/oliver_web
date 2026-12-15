import type { Market } from "@/lib/market/types";
import { cleanSymbol } from "./journal";

/** Assets followed without owning them. Pure and client-safe. */
export interface WatchItem {
  market: Market;
  symbol: string;
  addedAt: number;
}

export const MAX_WATCH_CRYPTO = 12;
/** Each stock costs one Twelve Data request per refresh; the free plan allows 8 a minute. */
export const MAX_WATCH_STOCKS = 8;

export const isWatched = (list: WatchItem[], market: Market, symbol: string) =>
  list.some((w) => w.market === market && w.symbol === symbol);

export function addWatch(list: WatchItem[], market: Market, raw: string, now = Date.now()): WatchItem[] | string {
  const symbol = cleanSymbol(market, raw);
  if (!symbol) return "Enter a valid ticker, like SOL or NVDA.";
  if (isWatched(list, market, symbol)) return `${symbol} is already on your watchlist.`;
  const max = market === "stock" ? MAX_WATCH_STOCKS : MAX_WATCH_CRYPTO;
  if (list.filter((w) => w.market === market).length >= max) {
    return market === "stock" ? `You can watch up to ${max} stocks on the free data plan.` : `You can watch up to ${max} coins.`;
  }
  return [...list, { market, symbol, addedAt: now }];
}
