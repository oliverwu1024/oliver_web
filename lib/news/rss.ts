/** RSS parsing and matching headlines to assets. Pure; feed text is untrusted and only ever becomes plain strings. */

export interface NewsItem {
  title: string;
  url: string;
  source: string;
  time: number; // ms
  summary: string;
  topic: "crypto" | "markets";
  /** Tickers of yours this is about. */
  assets: string[];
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
const NAMES: Record<string, string[]> = {
  BTC: ["Bitcoin"], ETH: ["Ethereum", "Ether"], SOL: ["Solana"], XRP: ["Ripple"], DOGE: ["Dogecoin"], ADA: ["Cardano"],
  ARB: ["Arbitrum"], OP: ["Optimism"], LINK: ["Chainlink"], AVAX: ["Avalanche"], AERO: ["Aerodrome"], JUP: ["Jupiter"],
  UNI: ["Uniswap"], AAVE: ["Aave"], POL: ["Polygon"], BNB: ["Binance Coin"], HYPE: ["Hyperliquid"], SUI: ["Sui"],
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Coins a headline mentions, by ticker or name. Case-sensitive, so "Optimism"
 * (the token) matches and "optimism" (the mood) doesn't. Two-letter tickers
 * are too ambiguous and rely on the name.
 */
export function mentions(text: string, asset: NewsAsset): boolean {
  const s = asset.symbol.toUpperCase();
  const words = [...(NAMES[s] ?? (asset.name && asset.name.length > 3 && asset.name !== s ? [asset.name] : []))];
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
    if (seen) seen.assets = [...new Set([...seen.assets, ...n.assets])];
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
