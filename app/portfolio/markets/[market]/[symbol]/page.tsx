import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { fmtPct, fmtPrice } from "@/lib/portfolio/format";
import { getCandles, type CandleResult } from "@/lib/market/candles";
import { costBasis } from "@/lib/journal/journal";
import { loadBuys, loadWatchlist } from "@/lib/journal/store";
import { isWatched } from "@/lib/journal/watchlist";
import { getDailyCandles } from "@/lib/market/daily";
import { getNews } from "@/lib/news/load";
import type { NewsAsset } from "@/lib/news/rss";
import { technicals } from "@/lib/market/technicals";
import { LABEL_TEXT, radar } from "@/lib/analysis/radar";
import {
  CHART_RANGE_LABEL,
  CHART_RANGES,
  INTERVAL_LABEL,
  INTERVALS,
  isChartRange,
  isInterval,
  isMarket,
  normalizeSymbol,
  RANGE_INTERVAL,
  rangeStart,
  type ChartRange,
  type Interval,
} from "@/lib/market/types";
import PriceChart, { type ChartLine, type ChartMarker } from "../../../_components/PriceChart";
import { NewsCard } from "../../../_components/NewsList";
import Tile from "../../../_components/Tile";
import { unwatch } from "../../../journal/actions";
import TickerSearch from "../../TickerSearch";
import WatchForm from "../../WatchForm";

type Params = Promise<{ market: string; symbol: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { symbol } = await params;
  return { title: `${normalizeSymbol(symbol) ?? "Chart"} · Markets` };
}

function signedPctClass(v: number | null) {
  if (v == null) return "";
  return v >= 0 ? "text-gain" : "text-loss";
}

async function SymbolNews({ asset }: { asset: NewsAsset }) {
  const now = new Date().getTime();
  const news = await getNews([asset], 24 * 7);
  return <NewsCard title={`${asset.symbol} news`} now={now} items={news.filter((n) => n.assets.length).slice(0, 8)} />;
}

const errMessage = (e: unknown) => (e instanceof Error ? e.message : "Could not load price data");

export default async function SymbolPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Promise<{ range?: string; bars?: string }>;
}) {
  await connection();
  if (!(await isOwner())) notFound();

  const { market, symbol: rawSymbol } = await params;
  const symbol = normalizeSymbol(rawSymbol);
  if (!isMarket(market) || !symbol) notFound();
  const sp = await searchParams;
  const range: ChartRange = isChartRange(sp.range) ? sp.range : "1y";
  const barsOverride = isInterval(sp.bars) ? sp.bars : null;
  const interval: Interval = barsOverride ?? RANGE_INTERVAL[range];

  // Chart candles at the chosen bar size; tiles always use daily candles so
  // their meaning (daily RSI, 200-day MA, 1y high) doesn't change with the view.
  const [chartRes, dailyRes] = await Promise.allSettled([
    interval === "1d" ? getDailyCandles(market, symbol) : getCandles(market, symbol, interval),
    interval === "1d" ? Promise.resolve(null) : getDailyCandles(market, symbol),
  ]);
  const [allBuys, watchlist] = await Promise.all([loadBuys().catch(() => []), loadWatchlist().catch(() => [])]);
  const buys = allBuys.filter((b) => b.market === market && b.symbol === symbol);
  const cost = costBasis(buys, {})[0];
  const watched = isWatched(watchlist, market, symbol);
  const chart: CandleResult | null = chartRes.status === "fulfilled" ? chartRes.value : null;
  const daily =
    interval === "1d" ? chart : dailyRes.status === "fulfilled" ? dailyRes.value : null;
  const error = chartRes.status === "rejected" ? errMessage(chartRes.reason) : null;
  const t = daily ? technicals(daily.candles, "1d") : null;
  const dip = daily ? radar(daily.candles) : null;
  const buyLines: ChartLine[] =
    dip?.levels.map((l) => ({ price: l.price, label: `Buy · ${l.sources[0]}`, color: "gain" as const })) ?? [];

  if (cost) buyLines.push({ price: cost.avgUsd, label: "Your average", color: "accent", dashed: false });
  const buyMarkers: ChartMarker[] = buys.map((b) => ({ t: Date.parse(b.date) / 1000, label: "Bought" }));

  const from = rangeStart(range);
  const inRange = chart ? chart.candles.filter((c) => from == null || c.t >= from) : [];
  const rangeChange =
    inRange.length > 0 ? ((inRange[inRange.length - 1].c - inRange[0].o) / inRange[0].o) * 100 : null;
  const lastPrice = chart?.candles[chart.candles.length - 1]?.c ?? t?.price ?? null;

  const base = `/portfolio/markets/${market}/${encodeURIComponent(symbol)}`;
  const href = (r: ChartRange, bars: Interval | null) => `${base}?range=${r}${bars ? `&bars=${bars}` : ""}`;
  const tab = (active: boolean) =>
    `px-2.5 py-1 text-xs font-mono rounded-md transition-colors ${
      active ? "bg-accent text-white" : "text-muted hover:text-foreground"
    }`;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <Link
            href={market === "stock" ? "/portfolio/markets?tab=stock" : "/portfolio/markets"}
            className="text-xs font-mono text-muted hover:text-foreground"
          >
            ← {market === "stock" ? "Stocks" : "Crypto"}
          </Link>
          <h2 className="text-2xl font-bold mt-1">
            {symbol}
            <span className="text-sm font-mono text-muted ml-2 uppercase">{market} · USD</span>
          </h2>
          {lastPrice != null && (
            <div className="mt-1 text-lg tabular-nums">
              {fmtPrice(lastPrice)}{" "}
              {rangeChange != null && (
                <span className={`text-sm ${signedPctClass(rangeChange)}`}>
                  {fmtPct(rangeChange, true)} {range === "max" ? "all time" : CHART_RANGE_LABEL[range]}
                </span>
              )}
              {dip && (
                <Link
                  href="/portfolio/insights"
                  className="ml-3 text-xs px-2 py-0.5 rounded-full border border-accent/30 bg-accent/10 text-accent align-middle"
                  title="Buy radar dip score (0–100)"
                >
                  Dip {dip.score} · {LABEL_TEXT[dip.label]}
                </Link>
              )}
            </div>
          )}
        </div>
        <div className="flex flex-col items-end gap-2">
          <TickerSearch key={`${market}:${symbol}`} market={market} />
          <div className="flex items-center gap-2">
            {watched ? (
              <form action={unwatch.bind(null, market, symbol)}>
                <button className="text-xs font-mono px-3 py-1.5 rounded-md border border-accent/40 text-accent hover:border-loss/40 hover:text-loss">
                  Watching · remove
                </button>
              </form>
            ) : (
              <WatchForm market={market} symbol={symbol} />
            )}
            <Link
              href={`/portfolio/journal?market=${market}&symbol=${encodeURIComponent(symbol)}`}
              className="text-xs font-mono px-3 py-1.5 rounded-md border border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30"
            >
              Log a buy
            </Link>
            {market === "stock" && (
              <Link href={`/portfolio/stocks/buy?symbol=${encodeURIComponent(symbol)}`} className="text-xs font-mono px-3 py-1.5 rounded-md bg-accent text-white">
                Buy
              </Link>
            )}
          </div>
          <nav aria-label="Range" className="flex flex-wrap gap-1 p-1 rounded-lg bg-surface border border-foreground/5">
            {CHART_RANGES.map((r) => (
              <Link key={r} href={href(r, null)} scroll={false} aria-current={r === range ? "page" : undefined} className={tab(r === range)}>
                {CHART_RANGE_LABEL[r]}
              </Link>
            ))}
          </nav>
          <nav aria-label="Bar size" className="flex items-center gap-1 text-xs">
            <span className="font-mono text-muted mr-1">Bars</span>
            {INTERVALS.map((i) => (
              <Link
                key={i}
                href={href(range, i === RANGE_INTERVAL[range] ? null : i)}
                scroll={false}
                aria-current={i === interval ? "true" : undefined}
                className={tab(i === interval)}
              >
                {INTERVAL_LABEL[i]}
              </Link>
            ))}
          </nav>
        </div>
      </div>

      {error && (
        <p className="p-4 rounded-xl border border-loss/30 bg-loss/10 text-sm">
          Couldn&apos;t load {symbol}: {error}
        </p>
      )}

      {t && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Tile
            label="RSI 14 (daily)"
            sub={
              <span className="text-muted">
                {t.rsi14 == null ? "—" : t.rsi14 < 30 ? "Oversold" : t.rsi14 > 70 ? "Overbought" : "Neutral"}
              </span>
            }
          >
            {t.rsi14?.toFixed(1) ?? "—"}
          </Tile>
          <Tile
            label="vs 200-day MA"
            sub={<span className="text-muted">50-day: {t.vsSma50Pct == null ? "—" : fmtPct(t.vsSma50Pct, true)}</span>}
          >
            <span className={signedPctClass(t.vsSma200Pct)}>
              {t.vsSma200Pct == null ? "—" : fmtPct(t.vsSma200Pct, true)}
            </span>
          </Tile>
          <Tile label="From 1y high" sub={<span className="text-muted">Daily ATR {t.atrPct?.toFixed(1) ?? "—"}% of price</span>}>
            <span className={signedPctClass(t.drawdown1yPct)}>
              {t.drawdown1yPct == null ? "—" : fmtPct(t.drawdown1yPct, true)}
            </span>
          </Tile>
          <Tile label="Nearest support" sub={<span className="text-muted">Resistance {fmtPrice(t.resistance)}</span>}>
            <span className="text-gain text-xl">{fmtPrice(t.support)}</span>
          </Tile>
        </div>
      )}

      {chart && (
        <section className="p-4 sm:p-6 rounded-2xl bg-surface border border-foreground/5">
          <PriceChart candles={chart.candles} interval={interval} visibleFrom={from} lines={buyLines} markers={buyMarkers} />
          <p className="mt-3 text-[11px] text-muted">
            {INTERVAL_LABEL[interval]} bars from {chart.source}. Green &ldquo;Buy&rdquo; lines are the radar&apos;s
            suggested limit levels.{buys.length > 0 && " Arrows mark your logged buys."} Scroll or drag for earlier history. Not financial advice.
          </p>
        </section>
      )}

      <Suspense fallback={<p className="text-sm text-muted">Loading news…</p>}>
        <SymbolNews asset={{ market, symbol }} />
      </Suspense>
    </>
  );
}
