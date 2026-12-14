import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { getPortfolio } from "@/lib/portfolio";
import { convertHoldings, convertSeries, getDisplayFx } from "@/lib/portfolio/fx";
import { cryptoTotals } from "@/lib/portfolio/totals";
import { fmtMoney } from "@/lib/portfolio/format";
import { isRange } from "@/lib/portfolio/types";
import AllocationCard from "../_components/AllocationCard";
import DefiPositions from "../_components/DefiPositions";
import Delta from "../_components/Delta";
import HoldingsTable from "../_components/HoldingsTable";
import { DemoNotice, FailedSources, UpdatedAt } from "../_components/Notices";
import Tile from "../_components/Tile";
import ValueChart from "../_components/ValueChart";

export const metadata: Metadata = { title: "Crypto · Portfolio" };

export default async function CryptoPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  await connection(); // always per request, never prerendered
  if (!(await isOwner())) notFound();

  const { range: rawRange } = await searchParams;
  const range = isRange(rawRange) ? rawRange : "1m";
  const [p, fx] = await Promise.all([getPortfolio(range), getDisplayFx()]);
  const { currency } = fx;
  const holdings = convertHoldings(p.holdings, fx.perUsd);
  const history = convertSeries(p.history, fx.perUsd);
  const t = cryptoTotals(holdings);

  return (
    <>
      <UpdatedAt at={p.updatedAt} />
      {p.demo && <DemoNotice what="Placeholder crypto holdings — add ZERION_API_KEY and your wallets to see real data." />}
      <FailedSources sources={p.sources} />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Tile label="Crypto net" sub={<Delta abs={t.change24h} pct={t.change24hPct} currency={currency} />}>
          {fmtMoney(t.net, currency)}
        </Tile>
        <Tile label="Assets">{fmtMoney(t.assets, currency)}</Tile>
        <Tile
          label="In DeFi"
          sub={<span className="text-muted">{t.assets > 0 ? ((t.deployed / t.assets) * 100).toFixed(1) : "0"}% of assets</span>}
        >
          {fmtMoney(t.deployed, currency)}
        </Tile>
        <Tile label="Debt">
          <span className={t.debt < 0 ? "text-loss" : ""}>{fmtMoney(t.debt, currency)}</span>
        </Tile>
      </div>

      <ValueChart history={history} range={range} basePath="/portfolio/crypto" currency={currency} />
      <AllocationCard holdings={holdings} currency={currency} />
      <DefiPositions holdings={holdings} currency={currency} />
      <HoldingsTable holdings={holdings} currency={currency} />
    </>
  );
}
