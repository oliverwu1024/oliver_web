import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { signOut } from "@/auth";
import { isOwner } from "@/lib/portfolio/access";
import { getPortfolio } from "@/lib/portfolio";
import { fmtUsd } from "@/lib/portfolio/format";
import { isRange } from "@/lib/portfolio/types";
import AllocationCard from "./_components/AllocationCard";
import DefiPositions from "./_components/DefiPositions";
import Delta from "./_components/Delta";
import HoldingsTable from "./_components/HoldingsTable";
import ValueChart from "./_components/ValueChart";

export const metadata: Metadata = {
  title: "Portfolio",
  robots: { index: false, follow: false, nocache: true },
};

function Tile({ label, children, sub }: { label: string; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="p-5 rounded-2xl bg-surface border border-foreground/5">
      <div className="text-xs font-mono text-muted uppercase tracking-wider mb-2">{label}</div>
      <div className="text-2xl font-bold tabular-nums">{children}</div>
      {sub && <div className="text-sm mt-1">{sub}</div>}
    </div>
  );
}

export default async function PortfolioPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  // Always render per request — this page must never be prerendered/static.
  await connection();
  // Second line of defence after proxy.ts — checked right next to the data.
  if (!(await isOwner())) notFound();

  const { range: rawRange } = await searchParams;
  const range = isRange(rawRange) ? rawRange : "1m";
  const p = await getPortfolio(range);

  const assets = p.holdings.reduce((a, h) => a + Math.max(h.value, 0), 0);
  const debt = p.holdings.reduce((a, h) => a + Math.min(h.value, 0), 0);
  const net = assets + debt;
  const deployed = p.holdings
    .filter((h) => h.kind !== "wallet" && h.value > 0)
    .reduce((a, h) => a + h.value, 0);
  const change24h = p.holdings.reduce((a, h) => a + (h.change24hAbs ?? 0), 0);
  const change24hPct = net - change24h !== 0 ? (change24h / Math.abs(net - change24h)) * 100 : null;
  const failed = p.sources.filter((s) => !s.ok);

  return (
    <div className="pt-28 pb-24 px-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <span className="text-sm font-mono text-accent tracking-wider uppercase block mb-2">Private</span>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Portfolio</h1>
            <p className="text-sm text-muted mt-1">
              Updated {new Date(p.updatedAt).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" })} · data cached up to 5 min
            </p>
          </div>
          <form
            action={async () => {
              "use server";
              await signOut({ redirectTo: "/" });
            }}
          >
            <button className="text-xs font-mono px-3 py-1.5 rounded-md border border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30 transition-colors">
              Sign out
            </button>
          </form>
        </header>

        {p.demo && (
          <div role="status" className="px-4 py-3 rounded-xl border border-accent/30 bg-accent/10 text-sm">
            <strong>Demo data.</strong> These are placeholder numbers. Add your API keys and wallets to
            the environment variables to see real holdings.
          </div>
        )}
        {failed.length > 0 && (
          <div role="alert" className="px-4 py-3 rounded-xl border border-loss/40 bg-loss/10 text-sm">
            <strong>⚠ Some sources failed, so totals are incomplete:</strong>
            <ul className="mt-1 list-disc list-inside text-muted">
              {failed.map((s) => (
                <li key={s.label}>
                  {s.label}: {s.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Tile label="Net worth" sub={<Delta abs={change24h} pct={change24hPct} />}>
            {fmtUsd(net)}
          </Tile>
          <Tile label="Assets">{fmtUsd(assets)}</Tile>
          <Tile label="In DeFi" sub={<span className="text-muted">{assets > 0 ? ((deployed / assets) * 100).toFixed(1) : "0"}% of assets</span>}>
            {fmtUsd(deployed)}
          </Tile>
          <Tile label="Debt">
            <span className={debt < 0 ? "text-loss" : ""}>{fmtUsd(debt)}</span>
          </Tile>
        </div>

        <ValueChart history={p.history} range={range} />

        <div className="grid lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            <AllocationCard holdings={p.holdings} />
          </div>
          <section className="p-6 rounded-2xl bg-surface border border-foreground/5 border-dashed flex flex-col justify-center">
            <h2 className="text-sm font-mono text-muted uppercase tracking-wider mb-2">Stocks · Schwab</h2>
            <p className="text-xl font-semibold">Coming soon</p>
            <p className="text-sm text-muted mt-2">
              Brokerage holdings will appear here once API access is set up.
            </p>
          </section>
        </div>

        <DefiPositions holdings={p.holdings} />
        <HoldingsTable holdings={p.holdings} />
      </div>
    </div>
  );
}
