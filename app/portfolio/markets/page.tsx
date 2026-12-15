import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { getPortfolio } from "@/lib/portfolio";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { fmtMoney, fmtPct, fmtPrice } from "@/lib/portfolio/format";
import { loadWatchlist } from "@/lib/journal/store";
import { LABEL_TEXT, radar } from "@/lib/analysis/radar";
import { getDailyCandles } from "@/lib/market/daily";
import { chartSymbol } from "@/lib/market/symbols";
import { isMarket, type Market } from "@/lib/market/types";
import TokenIcon from "../_components/TokenIcon";
import { unwatch } from "../journal/actions";
import TickerSearch from "./TickerSearch";
import WatchForm from "./WatchForm";

export const metadata: Metadata = { title: "Markets · Portfolio" };

/** Shortcuts until Schwab positions exist. No prices, to spare the free stock-data quota. */
const POPULAR_STOCKS: { group: string; items: [string, string][] }[] = [
  {
    group: "Index ETFs",
    items: [
      ["VOO", "Vanguard S&P 500"],
      ["VTI", "Vanguard Total US Market"],
      ["QQQ", "Invesco Nasdaq-100"],
      ["VXUS", "Vanguard Total International"],
      ["SCHD", "Schwab US Dividend"],
    ],
  },
  {
    group: "Large caps",
    items: [
      ["AAPL", "Apple"],
      ["MSFT", "Microsoft"],
      ["NVDA", "Nvidia"],
      ["GOOGL", "Alphabet"],
      ["AMZN", "Amazon"],
      ["META", "Meta"],
      ["TSLA", "Tesla"],
      ["BRK.B", "Berkshire Hathaway"],
    ],
  },
  {
    group: "Crypto-linked",
    items: [
      ["IBIT", "iShares Bitcoin Trust"],
      ["COIN", "Coinbase"],
      ["MSTR", "Strategy"],
    ],
  },
];

interface Row {
  symbol: string;
  name: string;
  iconUrl?: string;
  value: number;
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
      {tab === "crypto" ? <CryptoList /> : <StockList />}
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

async function CryptoList() {
  const [p, fx] = await Promise.all([getPortfolio("1d", { history: false }), getDisplayFx()]);

  // One row per chartable asset, merging wrapped/staked forms into the underlying.
  const rows = new Map<string, Row>();
  for (const h of p.holdings) {
    if (h.kind === "loan" || h.value < 10) continue;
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
  const list = [...rows.values()].sort((a, b) => b.value - a.value);

  return (
    <section className="rounded-2xl bg-surface border border-foreground/5 overflow-hidden">
      <h2 className="px-6 pt-5 pb-3 text-sm font-mono text-muted uppercase tracking-wider">Your crypto</h2>
      {list.length === 0 ? (
        <p className="px-6 pb-6 text-sm text-muted">No chartable holdings.</p>
      ) : (
        <ul className="divide-y divide-foreground/5">
          {list.map((r) => (
            <li key={r.symbol}>
              <Link
                href={`/portfolio/markets/crypto/${encodeURIComponent(r.symbol)}`}
                className="flex items-center gap-3 px-6 py-3 hover:bg-surface-2/40 transition-colors"
              >
                <TokenIcon src={r.iconUrl} symbol={r.symbol} />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{r.symbol}</div>
                  <div className="text-xs text-muted truncate">{r.name}</div>
                </div>
                <div className="text-right tabular-nums">
                  <div className="text-sm">{fmtPrice(r.price)}</div>
                  {r.change24hPct != null && (
                    <div className={`text-xs ${r.change24hPct >= 0 ? "text-gain" : "text-loss"}`}>
                      {fmtPct(r.change24hPct, true)}
                    </div>
                  )}
                </div>
                <div className="w-28 text-right text-sm tabular-nums text-muted">
                  {fmtMoney(r.value * fx.perUsd, fx.currency)}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function StockList() {
  return (
    <>
      <p className="text-sm text-muted">
        Your Schwab positions will be listed here once the API is connected. Until then, open any US stock or ETF
        above, or pick one below.
      </p>
      {POPULAR_STOCKS.map((g) => (
        <section key={g.group} className="p-6 rounded-2xl bg-surface border border-foreground/5">
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider mb-3">{g.group}</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {g.items.map(([sym, name]) => (
              <Link
                key={sym}
                href={`/portfolio/markets/stock/${encodeURIComponent(sym)}`}
                className="px-4 py-3 rounded-xl border border-foreground/5 hover:border-accent/40 hover:bg-surface-2/40 transition-colors"
              >
                <div className="font-semibold font-mono">{sym}</div>
                <div className="text-xs text-muted truncate">{name}</div>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
