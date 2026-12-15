import "server-only";
import { randomUUID } from "node:crypto";
import { getDailyCandles } from "@/lib/market/daily";
import type { Market } from "@/lib/market/types";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { assetId, MAX_BUYS, type Buy, type BuyInput } from "./journal";
import type { WatchItem } from "./watchlist";

/** Journal and watchlist storage, encrypted like everything else (secure-store.ts). */

export async function loadBuys(): Promise<Buy[]> {
  const b = await readEncrypted<Buy[]>("journal");
  return Array.isArray(b) ? b : [];
}
const saveBuys = (b: Buy[]) =>
  writeEncrypted("journal", [...b].sort((x, y) => y.date.localeCompare(x.date) || y.createdAt - x.createdAt));

export async function loadWatchlist(): Promise<WatchItem[]> {
  const w = await readEncrypted<WatchItem[]>("watchlist");
  return Array.isArray(w) ? w : [];
}
export const saveWatchlist = (w: WatchItem[]) => writeEncrypted("watchlist", w);

/** USD per 1 unit of a currency on a past day (ECB rates; weekends use the last business day). */
async function usdRateOn(currency: string, date: string): Promise<number | null> {
  if (currency === "USD") return 1;
  const res = await fetch(`https://api.frankfurter.dev/v1/${date}?base=${currency}&symbols=USD`, {
    cache: "force-cache",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res?.ok) return null;
  const rate = ((await res.json()) as { rates?: { USD?: number } }).rates?.USD;
  return rate && rate > 0 ? rate : null;
}

/** Add a buy, or replace the one with `id`. Returns an error message, or null when saved. */
export async function putBuy(input: BuyInput, id?: string): Promise<string | null> {
  const all = await loadBuys();
  const old = id ? all.find((b) => b.id === id) : undefined;
  if (id && !old) return "That buy no longer exists.";
  if (!id && all.length >= MAX_BUYS) return "The journal is full.";
  const usdRate = await usdRateOn(input.currency, input.date);
  if (!usdRate) return `No ${input.currency} exchange rate for that day. Enter the price in USD instead.`;
  const buy: Buy = { ...input, usdRate, id: old?.id ?? randomUUID(), createdAt: old?.createdAt ?? Date.now() };
  await saveBuys([...all.filter((b) => b.id !== buy.id), buy]);
  return null;
}

/** Log a filled order. The order's id becomes the entry's id, so logging it twice does nothing. */
export async function logFill(id: string, f: { date: string; symbol: string; qty: number; priceUsd: number; reason: string }): Promise<void> {
  const all = await loadBuys();
  if (all.some((b) => b.id === id)) return;
  await saveBuys([...all, {
    id, date: f.date, market: "stock", symbol: f.symbol, qty: f.qty, price: f.priceUsd, fees: 0, currency: "USD", usdRate: 1, thesis: f.reason, createdAt: Date.now(),
  }]);
}

export async function removeBuy(id: string): Promise<boolean> {
  const all = await loadBuys();
  const next = all.filter((b) => b.id !== id);
  if (next.length === all.length) return false;
  await saveBuys(next);
  return true;
}

/** Latest USD price per asset id. Assets without a price are left out. */
export async function latestPrices(assets: { market: Market; symbol: string }[]): Promise<Record<string, number>> {
  const ids = new Map(assets.map((a) => [assetId(a.market, a.symbol), a]));
  const out: Record<string, number> = {};
  for (const [id, a] of ids) {
    const c = await getDailyCandles(a.market, a.symbol).catch(() => null);
    const last = c?.candles[c.candles.length - 1]?.c;
    if (last) out[id] = last;
  }
  return out;
}
