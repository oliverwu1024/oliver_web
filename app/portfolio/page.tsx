import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { getPortfolio } from "@/lib/portfolio";
import { getCash } from "@/lib/portfolio/cash";
import { cryptoTotals } from "@/lib/portfolio/totals";
import { fmtUsd } from "@/lib/portfolio/format";
import ClassAllocation from "./_components/ClassAllocation";
import Delta from "./_components/Delta";
import { DemoNotice, FailedSources, UpdatedAt } from "./_components/Notices";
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

export default async function OverviewPage() {
  await connection(); // always per request, never prerendered
  if (!(await isOwner())) notFound();

  const crypto = await getPortfolio("1d", { history: false });
  const cash = await getCash();
  const c = cryptoTotals(crypto.holdings);
  const stocksValue: number | null = null; // Schwab not connected yet

  const netWorth = c.net + cash.totalUsd + (stocksValue ?? 0);
  const prevNet = netWorth - c.change24h;
  const changePct = prevNet !== 0 ? (c.change24h / Math.abs(prevNet)) * 100 : null;
  const topCrypto = crypto.holdings.filter((h) => h.value > 0).slice(0, 5);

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
        <Tile label="Net worth" sub={<Delta abs={c.change24h} pct={changePct} />}>
          {fmtUsd(netWorth)}
        </Tile>
        <Tile label="Crypto">{fmtUsd(c.net)}</Tile>
        <Tile label="Stocks" sub={<span className="text-muted">Not connected</span>}>
          <span className="text-muted">—</span>
        </Tile>
        <Tile label="Cash" sub={<span className="text-muted">{cash.accounts.length} accounts</span>}>
          {fmtUsd(cash.totalUsd)}
        </Tile>
      </div>

      <ClassAllocation
        slices={[
          { key: "crypto", label: "Crypto", value: c.net, color: "var(--series-1)" },
          { key: "stocks", label: "Stocks", value: stocksValue, color: "var(--series-2)" },
          { key: "cash", label: "Cash", value: cash.totalUsd, color: "var(--series-3)" },
        ]}
      />

      <div className="grid lg:grid-cols-3 gap-6">
        <SectionCard title="Crypto" href="/portfolio/crypto">
          <div className="text-2xl font-bold tabular-nums">{fmtUsd(c.net)}</div>
          <div className="text-sm mb-4">
            <Delta abs={c.change24h} pct={c.change24hPct} /> <span className="text-muted">24h</span>
          </div>
          <ul className="space-y-2 text-sm">
            {topCrypto.map((h) => (
              <li key={h.id} className="flex justify-between gap-3">
                <span className="truncate">
                  {h.symbol} <span className="text-muted">· {h.walletLabel}</span>
                </span>
                <span className="tabular-nums">{fmtUsd(h.value)}</span>
              </li>
            ))}
          </ul>
        </SectionCard>

        <SectionCard title="Stocks" href="/portfolio/stocks">
          <div className="flex-1 flex flex-col justify-center text-center py-6 rounded-xl border border-dashed border-foreground/15">
            <p className="font-semibold">Coming soon</p>
            <p className="text-sm text-muted mt-1">Schwab API access pending</p>
          </div>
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
                    {a.currency !== "USD" && (
                      <span className="block text-xs text-muted">
                        {a.valueUsd != null ? `≈ ${fmtUsd(a.valueUsd)}` : "no FX rate"}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </>
  );
}
