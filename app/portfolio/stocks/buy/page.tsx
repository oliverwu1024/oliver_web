import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { loadWatchlist } from "@/lib/journal/store";
import { localStamp } from "@/lib/market/zoned";
import { isOwner } from "@/lib/portfolio/access";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { nextSession } from "@/lib/schwab/checks";
import { dailyLimitUsd, orderLimitUsd, parseSymbol, reservedUsd, spentToday } from "@/lib/schwab/order";
import { loadOrders } from "@/lib/schwab/orders";
import { ordersEnabled } from "@/lib/schwab/place";
import BuyScreen from "./BuyScreen";

export const metadata: Metadata = { title: "Buy · Portfolio" };
export const maxDuration = 60;

const TZ = "Australia/Melbourne";

export default async function BuyPage({ searchParams }: { searchParams: Promise<{ symbol?: string; amount?: string }> }) {
  await connection();
  if (!(await isOwner())) notFound();

  const [sp, b, orders, watchlist] = await Promise.all([
    searchParams, getBrokerage(), loadOrders().catch(() => []), loadWatchlist().catch(() => []),
  ]);
  const now = new Date().getTime();
  const session = b.status === "ok" ? await nextSession(now).catch(() => null) : null;
  const marketOpen = !!session && session.start <= now;

  // Times people actually want, as Melbourne wall-clock values for the picker.
  const presets = session
    ? [
        { label: "5 min after open", t: session.start + 5 * 60_000 },
        { label: "1 hour after open", t: session.start + 60 * 60_000 },
        { label: "30 min before close", t: session.end - 30 * 60_000 },
      ].filter((p) => p.t > now + 2 * 60_000).map((p) => ({ label: p.label, value: localStamp(p.t, TZ) }))
    : [];

  return (
    <>
      <Link href="/portfolio/stocks" className="text-xs font-mono text-muted hover:text-foreground">← Stocks</Link>
      {b.status !== "ok" || !b.data ? (
        <p className="p-6 rounded-2xl bg-surface border border-foreground/5 text-sm">
          <Link href="/portfolio/stocks" className="text-accent hover:underline">Connect Schwab</Link> to buy stocks.
        </p>
      ) : (
        <BuyScreen
          enabled={ordersEnabled()}
          initialSymbol={parseSymbol(typeof sp.symbol === "string" ? sp.symbol : "") ?? ""}
          initialAmount={typeof sp.amount === "string" && /^\d+(\.\d{1,2})?$/.test(sp.amount) ? sp.amount : ""}
          holdings={b.data.positions.filter((p) => p.chartable).map((p) => p.symbol)}
          watching={watchlist.filter((w) => w.market === "stock").map((w) => w.symbol)}
          cashUsd={Math.max(0, b.data.cashUsd - reservedUsd(orders))}
          limitUsd={orderLimitUsd()}
          leftTodayUsd={Math.max(0, dailyLimitUsd() - spentToday(orders, now))}
          marketOpen={marketOpen}
          presets={presets}
        />
      )}
    </>
  );
}
