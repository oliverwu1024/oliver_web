import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { getPortfolio } from "@/lib/portfolio";
import { BOT_SYMBOL } from "@/lib/portfolio/types";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { fmtMoney, fmtPct, fmtPrice } from "@/lib/portfolio/format";
import { loadWatchlist } from "@/lib/journal/store";
import { LABEL_TEXT, radar } from "@/lib/analysis/radar";
import { getDailyCandles } from "@/lib/market/daily";
import { popularQuotes } from "@/lib/market/popular";
import { POPULAR } from "@/lib/market/popular-names";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { chartSymbol } from "@/lib/market/symbols";
import { isMarket, type Market } from "@/lib/market/types";
import TokenIcon from "../_components/TokenIcon";
import { unwatch } from "../journal/actions";
import TickerSearch from "./TickerSearch";
import WatchForm from "./WatchForm";

export const metadata: Metadata = { title: "Markets · Portfolio" };

interface Row {
  symbol: string;
  name: string;
  iconUrl?: string;
  value: number; // USD
  price: number | null;
  change24hPct: number | null;
}

export default async function MarketsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await connection();
  if (!(await isOwner())) notFound();

  const { tab: rawTab } = await searchParams;
  const tab: Market = isMarket(rawTab) ? rawTab : "crypto";

  const tabCls = (active: boolean) =>
    `px-4 py-1.5 text-sm rounded-lg transition-colors ${
      active ? "bg-accent text-white" : "text-muted hover:text-foreground"
    }`;

  return (
    <>
      <section className="p-6 rounded-2xl bg-surface border border-foreground/5 flex flex-wrap items-center justify-between gap-4">
        <nav aria-label="Market" className="flex gap-1 p-1 rounded-xl bg-surface-2/60 w-fit">
          <Link href="/portfolio/markets" aria-current={tab === "crypto" ? "page" : undefined} className={tabCls(tab === "crypto")}>
            Crypto
          </Link>
          <Link href="/portfolio/markets?tab=stock" aria-current={tab === "stock" ? "page" : undefined} className={tabCls(tab === "stock")}>
            Stocks
          </Link>
        </nav>
        <TickerSearch key={tab} market={tab} />
      </section>

      <Watchlist market={tab} />
      {tab === "crypto" ? <YourCrypto /> : <YourStocks />}
      <PopularGrids market={tab} />
    </>
  );
}

async function Watchlist({ market }: { market: Market }) {
  const list = (await loadWatchlist()).filter((w) => w.market === market);
  const rows = await Promise.all(
    list.map(async (w) => {
      const c = await getDailyCandles(market, w.symbol).catch(() => null);
      return { symbol: w.symbol, price: c?.candles[c.candles.length - 1]?.c ?? null, dip: c ? radar(c.candles) : null };
    }),
  );
  return (
    <section className="rounded-2xl bg-surface border border-foreground/5 overflow-hidden">
      <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Watchlist</h2>
          <p className="text-xs text-muted mt-1">Included in your buy radar, alerts and briefs.</p>
        </div>
        <WatchForm key={list.length} market={market} />
      </div>
      {rows.length > 0 && (
        <ul className="divide-y divide-foreground/5 border-t border-foreground/5">
          {rows.map((r) => (
            <li key={r.symbol} className="flex items-center gap-4 px-6 py-3 text-sm hover:bg-surface-2/40">
              <Link href={`/portfolio/markets/${market}/${encodeURIComponent(r.symbol)}`} className="flex-1 flex items-center justify-between gap-4">
                <span className="font-semibold">{r.symbol}</span>
                <span className="text-right tabular-nums">
                  {r.price == null ? <span className="text-muted">No price right now</span> : fmtPrice(r.price)}
                  {r.dip && <span className="block text-xs text-muted">Dip {r.dip.score} · {LABEL_TEXT[r.dip.label]}</span>}
                </span>
              </Link>
              <form action={unwatch.bind(null, market, r.symbol)}>
                <button aria-label={`Stop watching ${r.symbol}`} className="text-xs text-muted hover:text-loss">Remove</button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

async function YourCrypto() {
  const p = await getPortfolio("1d", { history: false });

  // One row per chartable asset, merging wrapped/staked forms into the underlying.
  const rows = new Map<string, Row>();
  for (const h of p.holdings) {
    if (h.kind === "loan" || h.value < 1 || h.symbol === BOT_SYMBOL) continue;
    const sym = chartSymbol(h.symbol);
    if (!sym) continue;
    const isBase = h.symbol.toUpperCase() === sym;
    const row = rows.get(sym);
    if (row) {
      row.value += h.value;
      if (isBase) Object.assign(row, { price: h.price, change24hPct: h.change24hPct, iconUrl: h.iconUrl ?? row.iconUrl, name: h.name });
    } else {
      rows.set(sym, {
        symbol: sym,
        name: isBase ? h.name : sym,
        iconUrl: isBase ? h.iconUrl : undefined,
        value: h.value,
        price: isBase ? h.price : null,
        change24hPct: isBase ? h.change24hPct : null,
      });
    }
  }
  return <Holdings market="crypto" title="Your crypto" rows={[...rows.values()]} empty="No coins worth $1 or more in your wallets." />;
}

async function YourStocks() {
  const b = await getBrokerage();
  if (!b.data) {
    return (
      <p className="p-6 rounded-2xl bg-surface border border-foreground/5 text-sm text-muted">
        <Link href="/portfolio/stocks" className="text-accent hover:underline">Connect Schwab</Link> to see your stocks and live prices here.
      </p>
    );
  }
  const rows = b.data.positions.filter((p) => p.chartable && p.qty > 0).map((p): Row => {
    const before = p.dayChangeUsd == null ? 0 : p.valueUsd - p.dayChangeUsd;
    return { symbol: p.symbol, name: p.name, value: p.valueUsd, price: p.valueUsd / p.qty, change24hPct: before > 0 ? (p.dayChangeUsd! / before) * 100 : null };
  });
  return <Holdings market="stock" title="Your stocks" rows={rows} empty="No stocks in your Schwab account yet." />;
}

async function Holdings({ market, title, rows, empty }: { market: Market; title: string; rows: Row[]; empty: string }) {
  const fx = await getDisplayFx();
  return (
    <section className="rounded-2xl bg-surface border border-foreground/5 overflow-hidden">
      <h2 className="px-6 pt-5 pb-3 text-sm font-mono text-muted uppercase tracking-wider">{title}</h2>
      {rows.length === 0 ? (
        <p className="px-6 pb-6 text-sm text-muted">{empty}</p>
      ) : (
        <ul className="divide-y divide-foreground/5">
          {rows.sort((a, b) => b.value - a.value).map((r) => (
            <li key={r.symbol}>
              <Link href={`/portfolio/markets/${market}/${encodeURIComponent(r.symbol)}`} className="flex items-center gap-3 px-6 py-3 hover:bg-surface-2/40 transition-colors">
                <TokenIcon src={r.iconUrl} symbol={r.symbol} />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{r.symbol}</div>
                  <div className="text-xs text-muted truncate">{r.name}</div>
                </div>
                <div className="text-right tabular-nums">
                  <div className="text-sm">{fmtPrice(r.price)}</div>
                  <Change pct={r.change24hPct} />
                </div>
                <div className="w-28 text-right text-sm tabular-nums text-muted">{fmtMoney(r.value * fx.perUsd, fx.currency)}</div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Change({ pct }: { pct: number | null }) {
  return pct == null ? null : <div className={`text-xs ${pct >= 0 ? "text-gain" : "text-loss"}`}>{fmtPct(pct, true)}</div>;
}

async function PopularGrids({ market }: { market: Market }) {
  const quotes = await popularQuotes(market);
  return (
    <>
      {POPULAR[market].map((g) => (
        <section key={g.group} className="p-6 rounded-2xl bg-surface border border-foreground/5">
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider mb-3">{g.group}</h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {g.items.map(({ symbol, name }) => {
              const q = quotes[symbol];
              return (
                <Link
                  key={symbol}
                  href={`/portfolio/markets/${market}/${encodeURIComponent(symbol)}`}
                  className="flex items-center gap-3 px-4 py-3 rounded-xl border border-foreground/5 hover:border-accent/40 hover:bg-surface-2/40 transition-colors"
                >
                  {market === "crypto" && <TokenIcon src={q?.iconUrl} symbol={symbol} />}
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{symbol}</div>
                    <div className="text-xs text-muted truncate">{name}</div>
                  </div>
                  {q && (
                    <div className="text-right tabular-nums">
                      <div className="text-sm">{fmtPrice(q.priceUsd)}</div>
                      <Change pct={q.changePct} />
                    </div>
                  )}
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}
