import { LABEL_TEXT, radar } from "@/lib/analysis/radar";
import { nameOf } from "@/lib/desk/names";
import { respond } from "@/lib/desk/respond";
import type { DeskMarkets } from "@/lib/desk/types";
import { loadWatchlist } from "@/lib/journal/store";
import { getDailyCandles } from "@/lib/market/daily";
import { popularQuotes } from "@/lib/market/popular";
import { POPULAR } from "@/lib/market/popular-names";
import { MARKETS } from "@/lib/market/types";

export const maxDuration = 60;

/** The watchlist with scores, and well-known names to browse. */
export const GET = (req: Request) =>
  respond(async () => {
    const [list, crypto, stock] = await Promise.all([loadWatchlist(), popularQuotes("crypto"), popularQuotes("stock")]);
    const quotes = { crypto, stock };
    const watching = await Promise.all(
      list.map(async ({ market, symbol }) => {
        const c = await getDailyCandles(market, symbol).catch(() => null);
        const dip = c && radar(c.candles);
        return { market, symbol, name: nameOf(market, symbol, symbol), priceUsd: c?.candles.at(-1)?.c ?? null, score: dip?.score ?? null, zone: dip ? LABEL_TEXT[dip.label] : null };
      }),
    );
    return {
      watching,
      groups: MARKETS.flatMap((market) =>
        POPULAR[market].map((g) => ({
          market,
          title: g.group,
          items: g.items.map(({ symbol, name }) => ({ symbol, name, priceUsd: quotes[market][symbol]?.priceUsd ?? null, changePct: quotes[market][symbol]?.changePct ?? null })),
        })),
      ),
    } satisfies DeskMarkets;
  }, req);
