/** RSS parsing and matching headlines to assets. Pure; feed text is untrusted and only ever becomes plain strings. */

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

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
  });
}

/** Plain text of one element: CDATA unwrapped, entities decoded, tags dropped. */
function field(item: string, tag: string): string {
  const m = item.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  if (!m) return "";
  const raw = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return decode(decode(raw).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

export function parseRss(xml: string, source: string, topic: NewsItem["topic"]): NewsItem[] {
  return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].flatMap(([item]) => {
    const title = field(item, "title").slice(0, 200);
    const time = Date.parse(field(item, "pubDate"));
    let url: URL;
    try {
      url = new URL(field(item, "link"));
    } catch {
      return [];
    }
    if (!title || Number.isNaN(time) || !/^https?:$/.test(url.protocol)) return [];
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|\.?tsrc$)/.test(k)) url.searchParams.delete(k);
    return [{ title, url: url.href, source, time, summary: field(item, "description").slice(0, 300), topic, assets: [] }];
  });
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

/** Merge feeds: recent only, newest first, one entry per story, tagged with the assets it concerns. */
export function mergeNews(feeds: NewsItem[][], assets: NewsAsset[], now: number, maxAgeHours: number): NewsItem[] {
  const byKey = new Map<string, NewsItem>();
  const oldest = now - maxAgeHours * 3_600_000;
  for (const n of feeds.flat()) {
    if (n.time < oldest || n.time > now + 3_600_000) continue;
    const key = n.title.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const seen = byKey.get(key);
    if (seen) {
      seen.assets = [...new Set([...seen.assets, ...n.assets])];
      if (!n.displayOnly) delete seen.displayOnly; // also published openly
    }
    else byKey.set(key, { ...n });
  }
  const coins = assets.filter((a) => a.market === "crypto");
  return [...byKey.values()]
    .map((n) => ({
      ...n,
      assets: [...new Set([...n.assets, ...coins.filter((a) => mentions(`${n.title} ${n.summary}`, a)).map((a) => a.symbol)])],
    }))
    .sort((a, b) => b.time - a.time);
}

/** Price tickers and converter pages that search feeds return as "news". */
const JUNK = /\b(exchange rate|live price|price history|price today|cash out|to USDC?\b.*\brate|how to buy|converter)\b/i;

/** Google News results: the real publisher is in <source> and repeated at the end of the title. */
export function parseGoogleNews(xml: string, symbol: string): NewsItem[] {
  const sources = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(([item]) => field(item, "source"));
  // parseRss may drop broken items, so match publishers by title instead of position.
  return parseRss(xml, "Google News", "crypto").flatMap((n) => {
    const source = sources.filter((s) => s && n.title.endsWith(` - ${s}`)).sort((a, b) => b.length - a.length)[0];
    const title = source ? n.title.slice(0, -(source.length + 3)) : n.title;
    return JUNK.test(title) ? [] : [{ ...n, title, source: source ?? n.source, summary: "", assets: [symbol], displayOnly: true }];
  });
}

/**
 * Like fairShare, but after everyone's first story the room is split by weight.
 * An asset without a weight gets that one story, then only leftover room.
 */
export function weightedShare<T extends Pick<NewsItem, "assets">>(items: T[], limit: number, weights: Map<string, number>): T[] {
  const queues = new Map<string, T[]>();
  for (const n of items) for (const a of n.assets) queues.set(a, [...(queues.get(a) ?? []), n]);
  const got = new Map<string, number>();
  const w = (a: string) => weights.get(a) ?? 0;
  // How full an asset's share is: 0 before its first story, so everyone starts first.
  const full = (a: string) => ((got.get(a) ?? 0) === 0 ? 0 : w(a) > 0 ? got.get(a)! / w(a) : Number.MAX_VALUE);
  const picked = new Set<T>();
  while (picked.size < limit) {
    for (const [a, q] of queues) {
      while (q.length && picked.has(q[0])) q.shift();
      if (!q.length) queues.delete(a);
    }
    const next = [...queues.keys()].sort((a, b) => full(a) - full(b) || w(b) - w(a))[0];
    if (!next) break;
    const story = queues.get(next)!.shift()!;
    picked.add(story);
    for (const a of story.assets) got.set(a, (got.get(a) ?? 0) + 1); // a shared story counts for each
  }
  return [...picked];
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
