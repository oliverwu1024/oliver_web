import { loadInsights } from "@/lib/analysis/load";
import { respond } from "@/lib/desk/respond";
import type { DeskNews, DeskNewsPage } from "@/lib/desk/types";
import { isMarket, normalizeSymbol } from "@/lib/market/types";
import { assetsOf, getNews } from "@/lib/news/load";
import { fairShare, type NewsItem } from "@/lib/news/rss";

export const maxDuration = 60;

const slim = (items: NewsItem[]): DeskNews[] => items.map(({ title, url, source, time, assets }) => ({ title, url, source, time, assets }));

/** A few stories on everything you follow, all of them with ?all=1, or one asset's with ?market=&symbol=. */
export const GET = (req: Request) =>
  respond(async () => {
    const q = new URL(req.url).searchParams;
    if (!q.has("symbol")) {
      const { radar } = await loadInsights({ maxAgeMs: 10 * 60_000 });
      if (q.has("all")) {
        const news = await getNews(assetsOf(radar));
        // Enough for every filter on the page, without sending a thousand stories.
        const named = new Set(news.flatMap((n) => n.assets));
        const keep = new Set([
          ...(["crypto", "markets"] as const).flatMap((t) => news.filter((n) => n.topic === t).slice(0, 60)),
          ...[...named].flatMap((a) => news.filter((n) => n.assets.includes(a)).slice(0, 50)),
        ]);
        const order = [...radar].sort((a, b) => b.market.localeCompare(a.market) || a.key.localeCompare(b.key)); // stocks, then coins
        return {
          stories: news.filter((n) => keep.has(n)).map(({ title, url, source, time, assets, topic, summary }) => ({ title, url, source, time, assets, topic, summary })),
          assets: [...new Set(order.map((r) => r.key))].filter((k) => named.has(k)),
        } satisfies DeskNewsPage;
      }
      return slim(fairShare(await getNews(assetsOf(radar)), 6));
    }
    const market = q.get("market");
    const symbol = normalizeSymbol(q.get("symbol")!);
    if (!isMarket(market) || !symbol) return null;
    const news = await getNews([{ market, symbol }], 24 * 7);
    return slim(news.filter((n) => n.assets.length).slice(0, 6));
  });
