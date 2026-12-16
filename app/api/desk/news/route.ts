import { loadInsights } from "@/lib/analysis/load";
import { buildNews } from "@/lib/desk/news";
import { respond } from "@/lib/desk/respond";
import type { DeskNews } from "@/lib/desk/types";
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
      if (q.has("all")) return buildNews(await getNews(assetsOf(radar)), radar);
      return slim(fairShare(await getNews(assetsOf(radar)), 6));
    }
    const market = q.get("market");
    const symbol = normalizeSymbol(q.get("symbol")!);
    if (!isMarket(market) || !symbol) return null;
    const news = await getNews([{ market, symbol }], 24 * 7);
    return slim(news.filter((n) => n.assets.length).slice(0, 6));
  }, req);
