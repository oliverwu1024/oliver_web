/** Matching headlines to assets, and sharing room between them. Pure. */

import { STABLECOINS } from "@/lib/market/symbols";

export interface NewsItem {
  title: string;
  url: string;
  source: string;
  time: number; // ms
  summary: string;
  topic: "crypto" | "markets";
  /** Tickers of yours this is about. */
  assets: string[];
  /** The publisher allows showing it here but nothing else, so it isn't given to Claude. */
  displayOnly?: boolean;
}

export interface NewsAsset {
  market: "crypto" | "stock";
  symbol: string;
  name?: string;
}

/** Names headlines use instead of the ticker. */
const COINS: Record<string, string[]> = {
  BTC: ["Bitcoin"], ETH: ["Ethereum", "Ether"], SOL: ["Solana"], XRP: ["Ripple"], DOGE: ["Dogecoin"], ADA: ["Cardano"],
  ARB: ["Arbitrum"], OP: ["Optimism"], LINK: ["Chainlink"], AVAX: ["Avalanche"], AERO: ["Aerodrome"], JUP: ["Jupiter"],
  UNI: ["Uniswap"], AAVE: ["Aave"], POL: ["Polygon"], BNB: ["Binance Coin"], HYPE: ["Hyperliquid"], SUI: ["Sui"],
};
/** Who is behind a stablecoin is as much its news as the coin itself. */
const ISSUERS: Record<string, string[]> = {
  USDC: ["USD Coin", "Circle"], USDT: ["Tether"], DAI: ["MakerDAO"], USDS: ["MakerDAO", "Sky Protocol"], SUSDS: ["Sky Protocol"], USDE: ["Ethena"], SUSDE: ["Ethena"],
  PYUSD: ["PayPal USD"], FDUSD: ["First Digital"], RLUSD: ["Ripple USD"], FRAX: ["Frax Finance"], EURC: ["Circle"],
};
/** Rules and worries about stablecoins in general concern every one of them. */
const ABOUT_ALL = ["stablecoin", "stablecoins", "Stablecoin", "Stablecoins"];
export const COIN_NAMES: Record<string, string[]> = { ...COINS, ...Object.fromEntries([...STABLECOINS].map((s) => [s, [...(ISSUERS[s] ?? []), ...ABOUT_ALL]])) };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Coins a headline mentions, by ticker or name. Case-sensitive, so "Optimism"
 * (the token) matches and "optimism" (the mood) doesn't. Two-letter tickers
 * are too ambiguous and rely on the name.
 */
export function mentions(text: string, asset: NewsAsset): boolean {
  const s = asset.symbol.toUpperCase();
  const words = [...(COIN_NAMES[s] ?? (asset.name && asset.name.length > 3 && asset.name !== s ? [asset.name] : []))];
  if (s.length > 2) words.push(s);
  return words.length > 0 && new RegExp(`(?<![\\w])(?:${words.map(esc).join("|")})(?![\\w])`).test(text);
}

/**
 * Pick up to `limit` stories so every asset gets a turn: each asset's newest
 * story first, then each one's second, and so on. Without this, names that are
 * written about all day push the others out. Expects newest first.
 */
export function fairShare<T extends Pick<NewsItem, "assets">>(items: T[], limit: number): T[] {
  const queues = new Map<string, T[]>();
  for (const n of items) for (const a of n.assets) queues.set(a, [...(queues.get(a) ?? []), n]);
  const picked = new Set<T>();
  while (picked.size < limit) {
    const before = picked.size;
    for (const q of queues.values()) {
      while (q.length && picked.has(q[0])) q.shift(); // already shown for another asset
      const next = q.shift();
      if (next && picked.size < limit) picked.add(next);
    }
    if (picked.size === before) break;
  }
  return [...picked];
}
