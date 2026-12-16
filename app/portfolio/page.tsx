import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { loadInsights } from "@/lib/analysis/load";
import { assetsOf, getNews } from "@/lib/news/load";
import { fairShare } from "@/lib/news/rss";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { getPortfolio } from "@/lib/portfolio";
import { getCash } from "@/lib/portfolio/cash";
import { convertHoldings, getDisplayFx } from "@/lib/portfolio/fx";
import { cryptoTotals } from "@/lib/portfolio/totals";
import { fmtMoney } from "@/lib/portfolio/format";
import ClassAllocation from "./_components/ClassAllocation";
import NetWorthChart, { type NetWorthPoint } from "./_components/NetWorthChart";
import { loadSnapshots, melbourneDate } from "@/lib/portfolio/snapshots";
import Delta from "./_components/Delta";
import { DemoNotice, FailedSources, UpdatedAt } from "./_components/Notices";
import { NewsCard } from "./_components/NewsList";
import Tile from "./_components/Tile";

export const metadata: Metadata = { title: "Portfolio" };

function SectionCard({
  title,
  href,
  children,
}: {
  title: string;
  href?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5 flex flex-col">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider">{title}</h2>
        {href && (
          <Link href={href} className="text-xs font-mono text-accent hover:underline">
            View →
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

async function YourNews() {
  const now = new Date().getTime();
  const { radar } = await loadInsights();
  const news = await getNews(assetsOf({ radar, stables: [] }));
  return <NewsCard title="News on your assets" href="/portfolio/news" now={now} items={fairShare(news, 6)} />;
}

export default async function OverviewPage() {
  await connection(); // always per request, never prerendered
  if (!(await isOwner())) notFound();

  const [crypto, cash, fx, snapshots, brokerage] = await Promise.all([
    getPortfolio("1d", { history: false }),
    getCash(),
    getDisplayFx(),
    loadSnapshots().catch(() => []),
    getBrokerage(),
  ]);
  const { currency, perUsd } = fx;
  const holdings = convertHoldings(crypto.holdings, perUsd);
  const c = cryptoTotals(holdings);
  const cashTotal = cash.totalUsd * perUsd;
  // The whole brokerage account, including its uninvested cash.
  const stocksValue = brokerage.data ? brokerage.data.totalUsd * perUsd : null;

  const netWorth = c.net + cashTotal + (stocksValue ?? 0);
  const prevNet = netWorth - c.change24h;
  const changePct = prevNet !== 0 ? (c.change24h / Math.abs(prevNet)) * 100 : null;
  // Convert each snapshot with that day's rate when we have it.
  const history: NetWorthPoint[] = snapshots.map((snap) => {
    const usdPer = snap.rates[currency];
    const k = usdPer ? 1 / usdPer : perUsd;
    return {
      t: snap.t,
      date: snap.date,
      crypto: snap.crypto * k,
      stocks: (snap.stocks ?? 0) * k,
      cash: snap.cash * k,
      total: snap.total * k,
      partial: snap.partial,
    };
  });
  // True change in total net worth vs the latest snapshot from an earlier
  // day (includes cash edits and deposits, unlike the 24h price move).
  const now = new Date(crypto.updatedAt);
  const today = melbourneDate(now);
  const yesterday = melbourneDate(new Date(now.getTime() - 864e5));
  const prevSnap = [...history].reverse().find((p) => p.date < today);
  const prevLabel = prevSnap?.date === yesterday ? "yesterday" : prevSnap?.date;
  // The day Schwab is first connected isn't a gain: compare without stocks.
  const prevHadStocks = snapshots.find((s) => s.date === prevSnap?.date)?.stocks != null;
  const vsSnap = prevSnap ? netWorth - (prevHadStocks ? 0 : (stocksValue ?? 0)) - prevSnap.total : null;
  const vsSnapPct = prevSnap && prevSnap.total !== 0 ? (vsSnap! / Math.abs(prevSnap.total)) * 100 : null;

  const topCrypto = holdings.filter((h) => h.value > 0).slice(0, 5);

  return (
    <>
      <UpdatedAt at={crypto.updatedAt} />
      {crypto.demo && (
        <DemoNotice what="Crypto numbers are placeholders until your API keys and wallets are set." />
      )}
      <FailedSources sources={crypto.sources} />
      {cash.error && (
        <div role="alert" className="px-4 py-3 rounded-xl border border-loss/40 bg-loss/10 text-sm">
          <strong>⚠ Cash:</strong> {cash.error} — some balances are excluded from totals.
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Tile
          label="Net worth"
          sub={
            <div className="space-y-0.5">
              <div>
                <Delta abs={c.change24h} pct={changePct} currency={currency} />{" "}
                <span className="text-muted text-xs" title="Rolling 24h change from crypto price moves only">
                  24h · crypto prices
                </span>
              </div>
              {prevSnap && (
                <div>
                  <Delta abs={vsSnap} pct={vsSnapPct} currency={currency} />{" "}
                  <span
                    className="text-muted text-xs"
                    title="Change in total net worth (crypto, cash, stocks) since that day's snapshot"
                  >
                    vs {prevLabel}
                    {prevSnap.partial && " (incomplete)"}
                  </span>
                </div>
              )}
            </div>
          }
        >
          {fmtMoney(netWorth, currency)}
        </Tile>
        <Tile label="Crypto">{fmtMoney(c.net, currency)}</Tile>
        <Tile
          label="Stocks"
          sub={
            <span className="text-muted">
              {stocksValue == null ? "Not connected" : brokerage.status === "ok" ? "Schwab, incl. cash" : "Last known, reconnect Schwab"}
            </span>
          }
        >
          {stocksValue == null ? <span className="text-muted">—</span> : fmtMoney(stocksValue, currency)}
        </Tile>
        <Tile label="Cash" sub={<span className="text-muted">{cash.accounts.length} accounts</span>}>
          {fmtMoney(cashTotal, currency)}
        </Tile>
      </div>

      <NetWorthChart points={history} currency={currency} />

      <ClassAllocation
        slices={[
          { key: "crypto", label: "Crypto", value: c.net, color: "var(--series-1)" },
          { key: "stocks", label: "Stocks", value: stocksValue, color: "var(--series-2)" },
          { key: "cash", label: "Cash", value: cashTotal, color: "var(--series-3)" },
        ]}
        currency={currency}
      />

      <div className="grid lg:grid-cols-3 gap-6">
        <SectionCard title="Crypto" href="/portfolio/crypto">
          <div className="text-2xl font-bold tabular-nums">{fmtMoney(c.net, currency)}</div>
          <div className="text-sm mb-4">
            <Delta abs={c.change24h} pct={c.change24hPct} currency={currency} /> <span className="text-muted">24h</span>
          </div>
          <ul className="space-y-2 text-sm">
            {topCrypto.map((h) => (
              <li key={h.id} className="flex justify-between gap-3">
                <span className="truncate">
                  {h.symbol} <span className="text-muted">· {h.walletLabel}</span>
                </span>
                <span className="tabular-nums">{fmtMoney(h.value, currency)}</span>
              </li>
            ))}
          </ul>
        </SectionCard>

        <SectionCard title="Stocks" href="/portfolio/stocks">
          {brokerage.data ? (
            <>
              <div className="text-2xl font-bold tabular-nums mb-4">{fmtMoney(stocksValue!, currency)}</div>
              <ul className="space-y-2 text-sm">
                {brokerage.data.positions.slice(0, 5).map((p) => (
                  <li key={p.symbol} className="flex justify-between gap-3">
                    <span className="truncate">{p.symbol}</span>
                    <span className="tabular-nums">{fmtMoney(p.valueUsd * perUsd, currency)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-sm text-muted">
              Not connected.{" "}
              <Link href="/portfolio/stocks" className="text-accent hover:underline">Set up Schwab →</Link>
            </p>
          )}
        </SectionCard>

        <SectionCard title="Cash" href="/portfolio/cash">
          {cash.accounts.length === 0 ? (
            <p className="text-sm text-muted">
              No cash accounts yet.{" "}
              <Link href="/portfolio/cash" className="text-accent hover:underline">Add one →</Link>
            </p>
          ) : (
            <ul className="space-y-3 text-sm">
              {cash.accounts.map((a) => (
                <li key={a.id} className="flex justify-between gap-3">
                  <span className="truncate">
                    {a.bank}
                    {a.name && <span className="text-muted"> · {a.name}</span>}
                  </span>
                  <span className="text-right tabular-nums">
                    {a.amount.toLocaleString("en-US", { style: "currency", currency: a.currency, currencyDisplay: "code" })}
                    {a.currency !== currency && (
                      <span className="block text-xs text-muted">
                        {a.valueUsd != null ? `≈ ${fmtMoney(a.valueUsd * perUsd, currency)}` : "no FX rate"}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <Suspense fallback={<p className="text-sm text-muted">Loading news…</p>}>
        <YourNews />
      </Suspense>
    </>
  );
}
