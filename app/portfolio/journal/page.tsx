import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { costBasis } from "@/lib/journal/journal";
import { latestPrices, loadBuys } from "@/lib/journal/store";
import { isMarket, normalizeSymbol } from "@/lib/market/types";
import { isOwner } from "@/lib/portfolio/access";
import { fmtMoney, fmtPct, fmtPrice, fmtQty, fmtSignedMoney } from "@/lib/portfolio/format";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { melbourneDate } from "@/lib/portfolio/snapshots";
import Tile from "../_components/Tile";
import JournalManager from "./JournalManager";

export const metadata: Metadata = { title: "Journal · Portfolio" };

const tone = (v: number | null) => (v == null ? "text-muted" : v >= 0 ? "text-gain" : "text-loss");

export default async function JournalPage({ searchParams }: { searchParams: Promise<{ market?: string; symbol?: string }> }) {
  await connection();
  if (!(await isOwner())) notFound();

  const sp = await searchParams;
  const symbol = typeof sp.symbol === "string" && !sp.symbol.includes("%") ? normalizeSymbol(sp.symbol) : null;
  const prefill = symbol && isMarket(sp.market) ? { market: sp.market, symbol } : undefined;

  const [buys, { currency, perUsd }] = await Promise.all([loadBuys(), getDisplayFx()]);
  const prices = await latestPrices(buys);
  const rows = costBasis(buys, prices);
  // Totals only cover assets with a live price, so cost and value stay comparable.
  const priced = rows.filter((r) => r.valueUsd != null);
  const cost = priced.reduce((a, r) => a + r.costUsd, 0);
  const pnl = priced.reduce((a, r) => a + r.pnlUsd!, 0);

  return (
    <>
      {rows.length > 0 && (
        <>
          <div className="grid sm:grid-cols-3 gap-4">
            <Tile label="Invested" sub={<span className="text-muted">Logged buys, fees included</span>}>{fmtMoney(cost * perUsd, currency)}</Tile>
            <Tile label="Worth now">{fmtMoney((cost + pnl) * perUsd, currency)}</Tile>
            <Tile label="Profit or loss" sub={<span className={tone(pnl)}>{cost > 0 ? fmtPct((pnl / cost) * 100, true) : "—"}</span>}>
              <span className={tone(pnl)}>{fmtSignedMoney(pnl * perUsd, currency)}</span>
            </Tile>
          </div>

          <section className="rounded-2xl bg-surface border border-foreground/5 overflow-hidden">
            <div className="px-6 pt-5 pb-3">
              <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Average cost</h2>
              <p className="text-xs text-muted mt-1">
                Only counts buys logged here, so it can differ from your wallets. Prices per unit are in USD.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead className="text-xs text-muted">
                  <tr className="border-y border-foreground/5">
                    <th scope="col" className="px-6 py-2 text-left font-medium">Asset</th>
                    {["Quantity", "Average cost", "Price now", "Invested", "Profit or loss"].map((h) => (
                      <th key={h} scope="col" className="px-3 last:pr-6 py-2 text-right font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-foreground/5">
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td className="px-6 py-3 font-semibold">
                        <Link href={`/portfolio/markets/${r.market}/${encodeURIComponent(r.symbol)}`} className="hover:text-accent">{r.symbol}</Link>
                      </td>
                      <td className="px-3 py-3 text-right">{fmtQty(r.qty)}</td>
                      <td className="px-3 py-3 text-right">{fmtPrice(r.avgUsd)}</td>
                      <td className="px-3 py-3 text-right">{fmtPrice(r.priceUsd)}</td>
                      <td className="px-3 py-3 text-right">{fmtMoney(r.costUsd * perUsd, currency)}</td>
                      <td className={`px-3 pr-6 py-3 text-right ${tone(r.pnlUsd)}`}>
                        {r.pnlUsd == null ? "—" : `${fmtSignedMoney(r.pnlUsd * perUsd, currency)} (${fmtPct(r.pnlPct!, true)})`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      <JournalManager buys={buys} prices={prices} today={melbourneDate()} prefill={prefill} currency={currency} perUsd={perUsd} />
    </>
  );
}
