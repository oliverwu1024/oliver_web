import { FLAG_TEXT, LABEL_TEXT, radar } from "@/lib/analysis/radar";
import { respond } from "@/lib/desk/respond";
import type { DeskAsset } from "@/lib/desk/types";
import { costBasis } from "@/lib/journal/journal";
import { loadBuys, loadWatchlist } from "@/lib/journal/store";
import { isWatched } from "@/lib/journal/watchlist";
import { getCandles } from "@/lib/market/candles";
import { getDailyCandles } from "@/lib/market/daily";
import { isChartRange, isInterval, isMarket, normalizeSymbol, RANGE_INTERVAL, rangeStart } from "@/lib/market/types";

export const maxDuration = 60;

export const GET = (req: Request) =>
  respond(async () => {
    const q = new URL(req.url).searchParams;
    const market = q.get("market");
    const symbol = normalizeSymbol(q.get("symbol") ?? "");
    if (!isMarket(market) || !symbol) return null;
    const asked = q.get("range");
    const range = isChartRange(asked) ? asked : "3m";
    const bars = q.get("bars");
    const interval = isInterval(bars) ? bars : RANGE_INTERVAL[range];

    const [daily, other, buys, watchlist] = await Promise.all([
      getDailyCandles(market, symbol),
      interval === "1d" ? null : getCandles(market, symbol, interval),
      loadBuys().catch(() => []),
      loadWatchlist().catch(() => []),
    ]);
    const { candles, source } = other ?? daily;
    if (!candles.length) throw new Error("No price history for this one");
    const from = rangeStart(range);
    const shown = candles.filter((c) => from == null || c.t >= from);
    const price = candles[candles.length - 1].c;
    const mine = buys.filter((b) => b.market === market && b.symbol === symbol);
    const cost = costBasis(mine, {})[0];
    // The dip score always comes from daily bars, whatever the chart shows.
    const r = radar(daily.candles);

    return {
      market, symbol, range, interval, source, from, candles,
      priceUsd: price,
      rangePct: shown.length ? (price / shown[0].o - 1) * 100 : null,
      dip: r && {
        score: r.score,
        zone: LABEL_TEXT[r.label],
        notes: r.flags.map((f) => FLAG_TEXT[f]),
        rsiDaily: r.rsiDaily,
        rsiWeekly: r.rsiWeekly,
        vs200Pct: r.vsSma200Pct,
        fromHighPct: r.drawdown1yPct,
        levels: r.levels.map((l) => ({ priceUsd: l.price, awayPct: l.distancePct, why: l.sources.join(", ") })),
      },
      journal: cost ? { qty: cost.qty, avgUsd: cost.avgUsd, buys: mine.map((b) => Date.parse(b.date) / 1000) } : null,
      watched: isWatched(watchlist, market, symbol),
    } satisfies DeskAsset;
  });
