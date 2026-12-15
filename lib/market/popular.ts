import "server-only";
import { cachedFor } from "@/lib/market/cache";
import { schwabGet } from "@/lib/schwab/oauth";
import { parseQuotes } from "@/lib/schwab/quotes";
import { POPULAR } from "./popular-names";
import type { Market } from "./types";

/** Prices for the well-known names, with one request per market. */

export interface Quote {
  priceUsd: number;
  changePct: number | null;
  iconUrl?: string;
}

async function coinQuotes(): Promise<Record<string, Quote>> {
  const items = POPULAR.crypto.flatMap((g) => g.items);
  const key = process.env.COINGECKO_API_KEY;
  const res = await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${items.map((i) => i.id).join(",")}`, {
    ...cachedFor(120, { accept: "application/json", ...(key ? { "x-cg-demo-api-key": key } : {}) }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`CoinGecko responded ${res.status}`);
  const rows = (await res.json()) as { id?: string; current_price?: number | null; price_change_percentage_24h?: number | null; image?: string }[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return Object.fromEntries(
    items.flatMap((i) => {
      const r = byId.get(i.id);
      return r?.current_price ? [[i.symbol, { priceUsd: r.current_price, changePct: r.price_change_percentage_24h ?? null, iconUrl: r.image }]] : [];
    }),
  );
}

async function stockQuotes(): Promise<Record<string, Quote>> {
  const symbols = POPULAR.stock.flatMap((g) => g.items.map((i) => i.symbol));
  const q = new URLSearchParams({ symbols: symbols.map((s) => s.replace(".", "/")).join(","), fields: "quote,extended,regular" });
  const quotes = parseQuotes(await schwabGet(`/marketdata/v1/quotes?${q}`));
  return Object.fromEntries(Object.entries(quotes).map(([s, x]) => [s, { priceUsd: x.lastUsd, changePct: x.changePct }]));
}

/** Prices for the popular list. Empty if the source can't be read: names still show. */
export async function popularQuotes(market: Market): Promise<Record<string, Quote>> {
  return (market === "crypto" ? coinQuotes() : stockQuotes()).catch((e) => {
    console.warn("[markets]", e instanceof Error ? e.message : e);
    return {};
  });
}
