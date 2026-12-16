import "server-only";
import { cachedFor } from "@/lib/market/cache";
import { coinOf, isStablecoin } from "@/lib/market/symbols";
import type { RadarRow } from "@/lib/analysis/load";
import type { StockSplit } from "./weights";
import { fairShare, mergeNews, parseGoogleNews, parseRss, weightedShare, type NewsAsset, type NewsItem } from "./rss";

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
/** Followed coins that the sites above rarely cover, and how to search for them. */
const SEARCHED: Record<string, string> = { AVAX: "Avalanche AVAX crypto", HYPE: "Hyperliquid HYPE" };
const searchFor = (a: NewsAsset) => (a.market !== "crypto" ? undefined : (SEARCHED[a.symbol] ?? (isStablecoin(a.symbol) ? `${a.symbol} stablecoin` : undefined)));
const MAX_TICKER_FEEDS = 60; // far above any real account; a guard, not a limit
const AT_ONCE = 8;

async function feed(
  source: string,
  url: string,
  topic: NewsItem["topic"],
  asset?: string,
  parse = (xml: string) => parseRss(xml, source, topic),
): Promise<NewsItem[]> {
  try {
    const res = await fetch(url, {
      ...cachedFor(900, { "user-agent": "portfolio-dashboard", accept: "application/rss+xml, application/xml, text/xml" }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`responded ${res.status}`);
    const items = parse(await res.text());
    return asset ? items.map((n) => ({ ...n, assets: [asset] })) : items;
  } catch (e) {
    console.warn(`[news] ${source}${asset ? ` ${asset}` : ""}: ${e instanceof Error ? e.message : e}`);
    return []; // one broken feed shouldn't hide the others
  }
}

const tickerUrl = (a: NewsAsset) =>
  `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(a.market === "stock" ? a.symbol.replace(".", "-") : `${a.symbol}-USD`)}&region=US&lang=en-US`;

/** Run jobs a few at a time, so thirty stocks don't mean thirty requests at once. */
async function inBatches<T>(jobs: (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < jobs.length; i += AT_ONCE) out.push(...(await Promise.all(jobs.slice(i, i + AT_ONCE).map((j) => j()))));
  return out;
}

export async function getNews(assets: NewsAsset[], maxAgeHours = 72, now = Date.now()): Promise<NewsItem[]> {
  const tickers = assets.filter((a) => a.market === "stock" || YAHOO_COINS.has(a.symbol)).slice(0, MAX_TICKER_FEEDS);
  const searched = assets.filter(searchFor);
  const feeds = await inBatches([
    ...FEEDS.map(([s, u, t]) => () => feed(s, u, t)),
    ...tickers.map((a) => () => feed("Yahoo Finance", tickerUrl(a), a.market === "stock" ? "markets" : "crypto", a.symbol)),
    ...searched.map((a) => () =>
      feed(
        "Google News",
        `https://news.google.com/rss/search?q=${encodeURIComponent(`${searchFor(a)} when:3d`)}&hl=en-US&gl=US&ceid=US:en`,
        "crypto", a.symbol, (xml) => parseGoogleNews(xml, a.symbol),
      ),
    ),
  ]);
  return mergeNews(feeds, assets, now, maxAgeHours);
}

/** Everything scored, and the stablecoins held, as things there can be news about. */
export const assetsOf = (d: { radar: Pick<RadarRow, "market" | "key" | "name">[]; stables: { symbol: string }[] }): NewsAsset[] => [
  ...d.radar.map((r) => ({ market: r.market, symbol: r.key, name: r.name })),
  ...[...new Set(d.stables.map((s) => coinOf(s.symbol)))].map((symbol) => ({ market: "crypto" as const, symbol, name: symbol })),
];

/**
 * A compact mix for Claude: stories about the investor's assets, sharing room
 * fairly between them, then the general picture. `stockShare` (0–1) splits both
 * between stocks and crypto, because crypto sites publish far more often. A side
 * with too few stories gives its room to the other. With `split` (see weights.ts)
 * the stock side is split again: half for companies, in equal turns, and half
 * for ETFs, each by its percentage.
 */
export function headlinesForAi(all: NewsItem[], stockShare = 0.5, split?: StockSplit, mine = 24, general = 10) {
  // A general site's story about a coin alone is crypto news.
  const aboutStocks = (n: NewsItem) => !split || !n.assets.length || n.assets.some((a) => split.companies.has(a) || split.etfs.has(a));
  const news = all.filter((n) => !n.displayOnly).map((n) => (n.topic === "markets" && !aboutStocks(n) ? { ...n, topic: "crypto" as const } : n));
  type Choose = (n: NewsItem[], limit: number) => NewsItem[];
  const pick = (from: NewsItem[], total: number, stocks: Choose, coins: Choose) => {
    const markets = from.filter((n) => n.topic === "markets");
    const crypto = from.filter((n) => n.topic === "crypto");
    const m = Math.min(markets.length, Math.max(Math.round(total * stockShare), total - crypto.length));
    return [...stocks(markets, m), ...coins(crypto, total - m)];
  };
  const stocks: Choose = (from, limit) => {
    if (!split) return fairShare(from, limit);
    // A story about a company and an ETF is company news.
    const ofCompanies = (n: NewsItem) => n.assets.filter((a) => split.companies.has(a));
    const companies = from.filter((n) => ofCompanies(n).length);
    const funds = from.filter((n) => !ofCompanies(n).length);
    const f = Math.min(funds.length, Math.max(Math.floor(limit / 2), limit - companies.length));
    const turns = fairShare(companies.map((n) => ({ n, assets: ofCompanies(n) })), limit - f);
    return [...turns.map((t) => t.n), ...weightedShare(funds, f, split.etfs)];
  };
  const newest: Choose = (n, limit) => n.slice(0, limit);
  const about = pick(news.filter((n) => n.assets.length), mine, stocks, fairShare);
  const rest = pick(news.filter((n) => !n.assets.length), general, newest, newest);
  return [...about, ...rest].map((n) => ({
    headline: n.title,
    source: n.source,
    url: n.url,
    time: new Date(n.time).toISOString(),
    summary: n.summary,
    ...(n.assets.length ? { yourAssets: n.assets } : {}),
  }));
}
