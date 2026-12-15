import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { fmtMoney, fmtPct } from "@/lib/portfolio/format";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { callbackIsOurs, schwabGet } from "@/lib/schwab/oauth";
import type { Brokerage } from "@/lib/schwab/parse";
import { parseQuotes, type PriceInfo } from "@/lib/schwab/quotes";
import { syncOrders } from "@/lib/schwab/orders";
import { loadScheduled } from "@/lib/schwab/scheduled-store";
import { disconnectSchwab } from "./actions";
import PasteForm from "./PasteForm";
import PositionsTable, { type PositionRow } from "./PositionsTable";
import OrderLists from "./OrderLists";

export const metadata: Metadata = { title: "Stocks · Portfolio" };

const when = (t: number) =>
  new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", dateStyle: "medium", timeStyle: "short" });
const tone = (v: number | null) => (v == null ? "text-muted" : v >= 0 ? "text-gain" : "text-loss");

/** Times are a nicety: if Schwab can't provide them the table still shows. */
async function priceTimes(symbols: string[]): Promise<Record<string, PriceInfo>> {
  if (!symbols.length) return {};
  const q = new URLSearchParams({ symbols: symbols.map((s) => s.replace(".", "/")).join(","), fields: "quote,extended,regular" });
  return schwabGet(`/marketdata/v1/quotes?${q}`).then(parseQuotes).catch(() => ({}));
}

/** The headline numbers on one line, like a brokerage statement. */
function AccountSummary({ d, money }: { d: Brokerage; money: (usd: number) => string }) {
  const value = d.totalUsd - d.cashUsd;
  const day = d.positions.reduce<number | null>((a, p) => (a == null || p.dayChangeUsd == null ? null : a + p.dayChangeUsd), 0);
  const costed = d.positions.filter((p) => p.avgUsd != null);
  const cost = costed.reduce((a, p) => a + p.avgUsd! * p.qty, 0);
  const gain = costed.reduce((a, p) => a + p.valueUsd, 0) - cost;
  const items: { label: string; text: string; pct?: number | null; tone?: string }[] = [
    { label: "Account value", text: money(d.totalUsd) },
    { label: "Cash", text: money(d.cashUsd) },
    { label: "Market value", text: money(value) },
    { label: "Day change", text: day == null ? "—" : money(day), pct: day != null && value - day > 0 ? (day / (value - day)) * 100 : null, tone: tone(day) },
    { label: "Cost basis", text: money(cost) },
    { label: "Gain or loss", text: money(gain), pct: cost > 0 ? (gain / cost) * 100 : null, tone: tone(gain) },
  ];
  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Account summary</h2>
      <dl className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-6 gap-y-5">
        {items.map((i, n) => (
          <div key={i.label} className={n === 0 ? "lg:border-r lg:border-foreground/10" : ""}>
            <dt className="text-xs text-muted">{i.label}</dt>
            <dd className={`mt-1 text-xl font-bold tabular-nums ${i.tone ?? ""}`}>
              {i.text}
              {i.pct != null && <span className="block text-sm font-normal">{fmtPct(i.pct, true)}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default async function StocksPage({ searchParams }: { searchParams: Promise<{ connect?: string }> }) {
  await connection();
  if (!(await isOwner())) notFound();

  const [sp, b, { currency, perUsd }] = await Promise.all([searchParams, getBrokerage(), getDisplayFx()]);
  const d = b.data;
  const [orders, scheduled, quotes] = await Promise.all([
    syncOrders().catch(() => []),
    loadScheduled().catch(() => []),
    b.status === "ok" && d ? priceTimes(d.positions.filter((p) => p.chartable).map((p) => p.symbol)) : ({} as Record<string, PriceInfo>),
  ]);
  const rows: PositionRow[] = (d?.positions ?? []).map((p) => {
    const quote = quotes[p.symbol];
    // What Schwab valued each share at, which is what the totals use.
    const price = p.chartable && p.qty > 0 ? p.valueUsd / p.qty : null;
    const prevClose = quote?.prevCloseUsd ?? null;
    const before = p.dayChangeUsd == null ? null : p.valueUsd - p.dayChangeUsd;
    const cost = p.avgUsd == null ? null : p.avgUsd * p.qty;
    return {
      symbol: p.symbol,
      name: p.name,
      chartable: p.chartable,
      qty: p.qty,
      price,
      lastUsd: quote?.lastUsd ?? null,
      lastAt: quote?.lastAt ?? null,
      regularUsd: quote?.regularUsd ?? null,
      priceChange: price != null && prevClose ? price - prevClose : null,
      priceChangePct: price != null && prevClose ? (price / prevClose - 1) * 100 : null,
      value: p.valueUsd,
      dayChange: p.dayChangeUsd,
      dayChangePct: before && before > 0 ? (p.dayChangeUsd! / before) * 100 : null,
      cost,
      gain: cost == null ? null : p.valueUsd - cost,
      gainPct: cost && cost > 0 ? (p.valueUsd / cost - 1) * 100 : null,
    };
  });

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
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-muted">
              {scheduled.length > 0 ? `${scheduled.length} scheduled ${scheduled.length === 1 ? "order" : "orders"} below` : "Schwab brokerage"}
            </p>
            <Link href="/portfolio/stocks/buy" className="px-5 py-2 text-sm rounded-lg bg-accent text-white">Buy stocks</Link>
          </div>
          <AccountSummary d={d} money={(v) => fmtMoney(v * perUsd, currency)} />
          <PositionsTable rows={rows} currency={currency} perUsd={perUsd} loadedAt={b.updatedAt} />
          <OrderLists orders={orders.slice(0, 10)} scheduled={scheduled} />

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
