import "server-only";
import { cachedFor } from "@/lib/market/cache";
import type { RadarRow } from "@/lib/analysis/load";
import { mergeNews, parseRss, type NewsAsset, type NewsItem } from "./rss";

/** Headlines from publishers' public RSS feeds. No keys, no cost; every link opens the original article. */

const cnbc = (id: number) => `https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=${id}`;
const FEEDS: [source: string, url: string, topic: NewsItem["topic"]][] = [
  ["Decrypt", "https://decrypt.co/feed", "crypto"],
  ["Cointelegraph", "https://cointelegraph.com/rss", "crypto"],
  ["The Block", "https://www.theblock.co/rss.xml", "crypto"],
  ["CNBC", cnbc(10000664), "markets"],
  ["CNBC", cnbc(20910258), "markets"],
  ["MarketWatch", "https://feeds.content.dowjones.io/public/rss/mw_bulletins", "markets"],
  ["Federal Reserve", "https://www.federalreserve.gov/feeds/press_monetary.xml", "markets"],
];
/** Yahoo has real feeds for these coins; for smaller ones it returns unrelated stories. */
const YAHOO_COINS = new Set(["BTC", "ETH", "SOL"]);
const MAX_TICKER_FEEDS = 12;

async function feed(source: string, url: string, topic: NewsItem["topic"], asset?: string): Promise<NewsItem[]> {
  try {
    const res = await fetch(url, {
      ...cachedFor(900, { "user-agent": "portfolio-dashboard", accept: "application/rss+xml, application/xml, text/xml" }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`responded ${res.status}`);
    const items = parseRss(await res.text(), source, topic);
    return asset ? items.map((n) => ({ ...n, assets: [asset] })) : items;
  } catch (e) {
    console.warn(`[news] ${source}${asset ? ` ${asset}` : ""}: ${e instanceof Error ? e.message : e}`);
    return []; // one broken feed shouldn't hide the others
  }
}

const tickerUrl = (a: NewsAsset) =>
  `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(a.market === "stock" ? a.symbol.replace(".", "-") : `${a.symbol}-USD`)}&region=US&lang=en-US`;

export async function getNews(assets: NewsAsset[], maxAgeHours = 72, now = Date.now()): Promise<NewsItem[]> {
  const tickers = assets.filter((a) => a.market === "stock" || YAHOO_COINS.has(a.symbol)).slice(0, MAX_TICKER_FEEDS);
  const feeds = await Promise.all([
    ...FEEDS.map(([s, u, t]) => feed(s, u, t)),
    ...tickers.map((a) => feed("Yahoo Finance", tickerUrl(a), a.market === "stock" ? "markets" : "crypto", a.symbol)),
  ]);
  return mergeNews(feeds, assets, now, maxAgeHours);
}

export const assetsOf = (radar: Pick<RadarRow, "market" | "key" | "name">[]): NewsAsset[] =>
  radar.map((r) => ({ market: r.market, symbol: r.key, name: r.name }));

/**
 * A compact mix for Claude: stories about the investor's assets first, then the
 * general picture. Crypto sites publish far more often than business ones, so
 * taking the newest stories would be nearly all crypto: `stockShare` (0–1) sets
 * the split instead. A side with too few stories gives its room to the other.
 */
export function headlinesForAi(news: NewsItem[], stockShare = 0.5, mine = 14, general = 12) {
  const pick = (from: NewsItem[], total: number) => {
    const markets = from.filter((n) => n.topic === "markets");
    const crypto = from.filter((n) => n.topic === "crypto");
    const want = Math.round(total * stockShare);
    const m = Math.min(markets.length, Math.max(want, total - crypto.length));
    return [...markets.slice(0, m), ...crypto.slice(0, total - m)];
  };
  const about = pick(news.filter((n) => n.assets.length), mine);
  const rest = pick(news.filter((n) => !n.assets.length), general);
  return [...about, ...rest].map((n) => ({
    headline: n.title,
    source: n.source,
    url: n.url,
    time: new Date(n.time).toISOString(),
    summary: n.summary,
    ...(n.assets.length ? { yourAssets: n.assets } : {}),
  }));
}
