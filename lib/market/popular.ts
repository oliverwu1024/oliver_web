import "server-only";
import { MARKET_DATA_TAG } from "@/lib/portfolio/redis";
import { schwabGet } from "@/lib/schwab/oauth";
import { parseQuotes } from "@/lib/schwab/quotes";
import type { Market } from "./types";

/** Well-known names to browse on the Markets page, with one price request per market. */

export interface Popular {
  symbol: string;
  name: string;
  /** CoinGecko id (coins only). */
  id?: string;
}

const coin = (symbol: string, name: string, id: string): Popular => ({ symbol, name, id });
const stock = (symbol: string, name: string): Popular => ({ symbol, name });

export const POPULAR: Record<Market, { group: string; items: Popular[] }[]> = {
  crypto: [
    {
      group: "Largest coins",
      items: [
        coin("BTC", "Bitcoin", "bitcoin"), coin("ETH", "Ethereum", "ethereum"), coin("SOL", "Solana", "solana"), coin("XRP", "XRP", "ripple"),
        coin("BNB", "BNB", "binancecoin"), coin("DOGE", "Dogecoin", "dogecoin"), coin("ADA", "Cardano", "cardano"), coin("AVAX", "Avalanche", "avalanche-2"),
      ],
    },
    {
      group: "DeFi and networks",
      items: [
        coin("LINK", "Chainlink", "chainlink"), coin("UNI", "Uniswap", "uniswap"), coin("AAVE", "Aave", "aave"), coin("HYPE", "Hyperliquid", "hyperliquid"),
        coin("ARB", "Arbitrum", "arbitrum"), coin("OP", "Optimism", "optimism"), coin("SUI", "Sui", "sui"), coin("AERO", "Aerodrome", "aerodrome-finance"),
      ],
    },
  ],
  stock: [
    {
      group: "Index ETFs",
      items: [
        stock("VOO", "Vanguard S&P 500"), stock("VTI", "Vanguard Total US Market"), stock("QQQ", "Invesco Nasdaq-100"),
        stock("VXUS", "Vanguard Total International"), stock("SCHD", "Schwab US Dividend"), stock("VT", "Vanguard Total World"),
        stock("IWM", "iShares Russell 2000"), stock("GLD", "SPDR Gold"),
      ],
    },
    {
      group: "Large companies",
      items: [
        stock("AAPL", "Apple"), stock("MSFT", "Microsoft"), stock("NVDA", "Nvidia"), stock("GOOGL", "Alphabet"),
        stock("AMZN", "Amazon"), stock("META", "Meta"), stock("TSLA", "Tesla"), stock("BRK.B", "Berkshire Hathaway"),
      ],
    },
    { group: "Crypto-linked", items: [stock("IBIT", "iShares Bitcoin Trust"), stock("ETHA", "iShares Ethereum Trust"), stock("COIN", "Coinbase"), stock("MSTR", "Strategy")] },
  ],
};

export interface Quote {
  priceUsd: number;
  changePct: number | null;
  iconUrl?: string;
}

async function coinQuotes(): Promise<Record<string, Quote>> {
  const items = POPULAR.crypto.flatMap((g) => g.items);
  const key = process.env.COINGECKO_API_KEY;
  const res = await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${items.map((i) => i.id).join(",")}`, {
    headers: { accept: "application/json", ...(key ? { "x-cg-demo-api-key": key } : {}) },
    next: { revalidate: 120, tags: [MARKET_DATA_TAG] },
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
