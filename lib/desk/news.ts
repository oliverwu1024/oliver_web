import type { NewsAsset, NewsItem } from "@/lib/news/rss";
import type { DeskNewsPage } from "./types";

/** Enough stories for every filter on the News page, without sending a thousand. Expects newest first. */
export function buildNews(news: NewsItem[], followed: readonly Pick<NewsAsset, "market" | "symbol">[]): DeskNewsPage {
  const named = new Set(news.flatMap((n) => n.assets));
  const keep = new Set([
    ...(["crypto", "markets"] as const).flatMap((t) => news.filter((n) => n.topic === t).slice(0, 60)),
    ...[...named].flatMap((a) => news.filter((n) => n.assets.includes(a)).slice(0, 50)),
  ]);
  const order = [...followed].sort((a, b) => b.market.localeCompare(a.market) || a.symbol.localeCompare(b.symbol)); // stocks, then coins
  return {
    stories: news.filter((n) => keep.has(n)).map(({ title, url, source, time, assets, topic, summary }) => ({ title, url, source, time, assets, topic, summary })),
    assets: [...new Set(order.map((r) => r.symbol))].filter((k) => named.has(k)),
  };
}
