import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { callbackIsOurs } from "@/lib/schwab/oauth";
import { dailyLimitUsd, orderLimitUsd, spentToday, type OrderStatus } from "@/lib/schwab/order";
import { syncOrders } from "@/lib/schwab/orders";
import { ordersEnabled } from "@/lib/schwab/place";
import Delta from "../_components/Delta";
import Tile from "../_components/Tile";
import { disconnectSchwab } from "./actions";
import PasteForm from "./PasteForm";
import BuyTicket from "./BuyTicket";

export const metadata: Metadata = { title: "Stocks · Portfolio" };

const STATUS_TEXT: Record<OrderStatus, string> = {
  submitting: "Sending", unknown: "Unconfirmed, check Schwab", working: "Waiting to fill", filled: "Bought", rejected: "Refused", canceled: "Cancelled", "not-placed": "Not placed",
};

const when = (t: number) =>
  new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", dateStyle: "medium", timeStyle: "short" });
const tone = (v: number | null) => (v == null ? "text-muted" : v >= 0 ? "text-gain" : "text-loss");

export default async function StocksPage({ searchParams }: { searchParams: Promise<{ connect?: string }> }) {
  await connection();
  if (!(await isOwner())) notFound();

  const [sp, b, { currency, perUsd }] = await Promise.all([searchParams, getBrokerage(), getDisplayFx()]);
  const d = b.data;
  const orders = await syncOrders().catch(() => []);
  const leftToday = Math.max(0, dailyLimitUsd() - spentToday(orders, new Date().getTime()));
  const day = d?.positions.reduce<number | null>((a, p) => (a == null || p.dayChangeUsd == null ? null : a + p.dayChangeUsd), 0) ?? null;
  const prev = d && day != null ? d.totalUsd - day : 0;
  const costed = d?.positions.filter((p) => p.avgUsd != null) ?? [];
  const cost = costed.reduce((a, p) => a + p.avgUsd! * p.qty, 0);
  const pnl = costed.reduce((a, p) => a + p.valueUsd, 0) - cost;

  return (
    <>
      {sp.connect === "failed" && (
        <p role="alert" className="p-3 rounded-xl border border-loss/30 bg-loss/10 text-sm">
          Schwab sign-in didn&apos;t finish. Press Connect Schwab to try again.
        </p>
      )}

      {b.status !== "ok" && (
        <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
          <h2 className="text-lg font-semibold">
            {b.status === "expired" ? "Sign in to Schwab again" : b.status === "error" ? "Schwab isn't responding" : "Connect Schwab"}
          </h2>
          <p className="mt-1 text-sm text-muted max-w-2xl">
            {b.status === "off" && "Add SCHWAB_CLIENT_ID and SCHWAB_CLIENT_SECRET to turn this on."}
            {b.status === "disconnected" && "You log in on Schwab's own site. This dashboard never sees your password, and the login lasts 7 days."}
            {b.status === "expired" && "Schwab logins last 7 days."}
            {b.status === "error" && "This usually clears up by itself. If it doesn't, sign in again."}
            {d && b.updatedAt && ` Showing your positions from ${when(b.updatedAt)}.`}
          </p>
          {b.status !== "off" && (
            <>
              {/* A plain link: it leaves the site, and the route must never be prefetched. */}
              <a
                href="/api/schwab/connect"
                {...(callbackIsOurs() ? {} : { target: "_blank", rel: "noreferrer" })}
                className="inline-block mt-4 px-4 py-2 text-sm rounded-lg bg-accent text-white"
              >
                Connect Schwab
              </a>
              {!callbackIsOurs() && <PasteForm />}
            </>
          )}
        </section>
      )}

      {d && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Tile
              label="Account value"
              sub={day != null && <Delta abs={day * perUsd} pct={prev > 0 ? (day / prev) * 100 : null} currency={currency} />}
            >
              {fmtMoney(d.totalUsd * perUsd, currency)}
            </Tile>
            <Tile label="Invested" sub={<span className="text-muted">{d.positions.length} positions</span>}>
              {fmtMoney((d.totalUsd - d.cashUsd) * perUsd, currency)}
            </Tile>
            <Tile label="Cash" sub={<span className="text-muted">In the brokerage account</span>}>{fmtMoney(d.cashUsd * perUsd, currency)}</Tile>
            <Tile label="Unrealised profit" sub={<span className={tone(pnl)}>{cost > 0 ? fmtPct((pnl / cost) * 100, true) : "—"}</span>}>
              <span className={tone(pnl)}>{fmtMoney(pnl * perUsd, currency)}</span>
            </Tile>
          </div>

          <section className="rounded-2xl bg-surface border border-foreground/5 overflow-hidden">
            <h2 className="px-6 pt-5 pb-3 text-sm font-mono text-muted uppercase tracking-wider">Positions</h2>
            {d.positions.length === 0 ? (
              <p className="px-6 pb-6 text-sm text-muted">No positions in this account.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm tabular-nums">
                  <thead className="text-xs text-muted">
                    <tr className="border-y border-foreground/5">
                      <th scope="col" className="px-6 py-2 text-left font-medium">Holding</th>
                      {["Shares", "Average cost", "Today", "Value", "Profit or loss", "Weight"].map((h) => (
                        <th key={h} scope="col" className="px-3 last:pr-6 py-2 text-right font-medium">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-foreground/5">
                    {d.positions.map((p) => {
                      const c = p.avgUsd == null ? null : p.avgUsd * p.qty;
                      const gain = c == null ? null : p.valueUsd - c;
                      return (
                        <tr key={p.symbol}>
                          <td className="px-6 py-3">
                            {p.chartable ? (
                              <Link href={`/portfolio/markets/stock/${encodeURIComponent(p.symbol)}`} className="font-semibold hover:text-accent">{p.symbol}</Link>
                            ) : (
                              <span className="font-semibold">{p.symbol}</span>
                            )}
                            <div className="text-xs text-muted max-w-56 truncate">{p.name}</div>
                          </td>
                          <td className="px-3 py-3 text-right">{fmtQty(p.qty)}</td>
                          <td className="px-3 py-3 text-right">{fmtPrice(p.avgUsd)}</td>
                          <td className={`px-3 py-3 text-right ${tone(p.dayChangeUsd)}`}>
                            {p.dayChangeUsd == null ? "—" : fmtMoney(p.dayChangeUsd * perUsd, currency)}
                          </td>
                          <td className="px-3 py-3 text-right">{fmtMoney(p.valueUsd * perUsd, currency)}</td>
                          <td className={`px-3 py-3 text-right ${tone(gain)}`}>
                            {gain == null ? "—" : fmtMoney(gain * perUsd, currency)}
                            {gain != null && c! > 0 && <div className="text-xs">{fmtPct((gain / c!) * 100, true)}</div>}
                          </td>
                          <td className="px-3 pr-6 py-3 text-right text-muted">{d.totalUsd > 0 ? `${((p.valueUsd / d.totalUsd) * 100).toFixed(1)}%` : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {b.status === "ok" && <BuyTicket enabled={ordersEnabled()} limitUsd={orderLimitUsd()} leftTodayUsd={leftToday} cashUsd={d.cashUsd} />}

          {orders.length > 0 && (
            <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
              <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Orders placed here</h2>
              <ul className="mt-2 divide-y divide-foreground/5 text-sm">
                {orders.slice(0, 10).map((o) => (
                  <li key={o.id} className="py-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <span>
                      <span className="font-semibold">{o.symbol}</span>{" "}
                      <span className="tabular-nums">{fmtQty(o.filledShares || o.shares)} at {fmtPrice(o.fillPriceUsd ?? o.estPriceUsd)}</span>
                      <span className="text-muted"> · {when(o.placedAt)}</span>
                    </span>
                    <span className={o.status === "filled" ? "text-gain" : o.status === "working" ? "text-muted" : "text-loss"}>{STATUS_TEXT[o.status]}</span>
                    {o.message && o.status !== "filled" && <span className="w-full text-xs text-muted">{o.message}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
            <p>
              {b.status === "ok" && b.signInExpires && (
                <>
                  Signed in until {when(b.signInExpires)}.{" "}
                  <a href="/api/schwab/connect" className="text-accent hover:underline">Renew now</a>
                </>
              )}
            </p>
            <form action={disconnectSchwab}>
              <button className="hover:text-loss">Disconnect</button>
            </form>
          </div>
        </>
      )}
    </>
  );
}
