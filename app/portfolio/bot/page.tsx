import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { loadBot, type BotData } from "@/lib/hyperliquid/load";
import { isOwner } from "@/lib/portfolio/access";
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { getDisplayFx } from "@/lib/portfolio/fx";
import PerformanceChart from "./PerformanceChart";

export const metadata: Metadata = { title: "Bot · Portfolio" };

const card = "p-6 rounded-2xl bg-surface border border-foreground/5";
const heading = "text-sm font-mono text-muted uppercase tracking-wider";
const tone = (v: number | null) => (v == null ? "text-muted" : v === 0 ? "" : v > 0 ? "text-gain" : "text-loss");
const when = (t: number) =>
  new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
function held(ms: number) {
  const m = Math.round(ms / 60_000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${(m / 1440).toFixed(1)}d`;
}

function Table({ title, note, head, rows, empty }: { title: string; note?: string; head: string[]; rows: { key: string; cells: React.ReactNode[] }[]; empty: string }) {
  return (
    <section className="rounded-2xl bg-surface border border-foreground/5 overflow-hidden">
      <div className="px-6 pt-5 pb-3">
        <h2 className={heading}>{title}</h2>
        {note && <p className="mt-1 text-xs text-muted">{note}</p>}
      </div>
      {rows.length === 0 ? (
        <p className="px-6 pb-6 text-sm text-muted">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="text-xs text-muted">
              <tr className="border-y border-foreground/5">
                {head.map((h, i) => <th key={h} scope="col" className={`py-2 font-medium whitespace-nowrap ${i ? "text-right px-3 last:pr-6" : "text-left pl-6 pr-3"}`}>{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/5">
              {rows.map((r) => (
                <tr key={r.key}>
                  {r.cells.map((c, i) => <td key={i} className={`py-3 whitespace-nowrap ${i ? "text-right px-3 last:pr-6" : "pl-6 pr-3"}`}>{c}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const Side = ({ long, children }: { long: boolean; children: React.ReactNode }) => (
  <span className={`text-xs px-2 py-0.5 rounded-full ${long ? "bg-gain/15 text-gain" : "bg-loss/15 text-loss"}`}>{children}</span>
);

export default async function BotPage() {
  await connection();
  if (!(await isOwner())) notFound();

  const { currency, perUsd } = await getDisplayFx();
  let d: BotData | null;
  try {
    d = await loadBot();
  } catch (e) {
    return (
      <p role="alert" className="p-4 rounded-xl border border-loss/30 bg-loss/10 text-sm">
        Couldn&apos;t load the bot: {e instanceof Error ? e.message : "unknown error"}.
      </p>
    );
  }
  if (!d) {
    return (
      <section className={card}>
        <h2 className="text-lg font-semibold">No bot wallet found</h2>
        <p className="mt-2 text-sm text-muted max-w-2xl">
          This page follows the wallet labelled <code className="font-mono">tradebot</code> in <code className="font-mono">EVM_WALLETS</code>. To follow
          a different one, set <code className="font-mono">HYPERLIQUID_WALLET</code> to its label. Only the address is used, never a key.
        </p>
      </section>
    );
  }

  const money = (v: number | null) => (v == null ? "—" : fmtMoney(v * perUsd, currency));
  const signed = (v: number | null) => <span className={tone(v)}>{money(v)}</span>;
  const s = d.stats;
  const openPnl = d.positions.reduce((a, p) => a + p.pnlUsd, 0);

  return (
    <>
      <section className={card}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className={heading}>Hyperliquid bot</h2>
          <p className="text-xs text-muted">{d.label} · wallet ending {d.addressEnd} · read-only</p>
        </div>
        {d.unused && (
          <p className="mt-3 text-sm text-muted">
            No activity on this account yet. Everything below fills in by itself once the bot&apos;s wallet has money on Hyperliquid and starts trading. If the
            bot is already running, check that it trades from this wallet.
          </p>
        )}
        <dl className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-6 gap-y-5">
          {([
            ["Account value", money(d.accountUsd), ""],
            ["Open positions", money(d.positions.length ? openPnl : null), tone(d.positions.length ? openPnl : null)],
            ["Profit today", money(d.performance.day.pnlUsd), tone(d.performance.day.pnlUsd)],
            ["Profit, 30 days", money(d.performance.month.pnlUsd), tone(d.performance.month.pnlUsd)],
            ["Profit, all time", money(d.performance.allTime.pnlUsd), tone(d.performance.allTime.pnlUsd)],
            ["Funding, 7 days", money(d.fundingUsd), tone(d.fundingUsd)],
          ] as const).map(([k, v, c], i) => (
            <div key={k} className={i === 0 ? "lg:border-r lg:border-foreground/10" : ""}>
              <dt className="text-xs text-muted">{k}</dt>
              <dd className={`mt-1 text-xl font-bold tabular-nums ${c}`}>{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <PerformanceChart performance={d.performance} currency={currency} perUsd={perUsd} />

      <section className={card}>
        <h2 className={heading}>How it trades</h2>
        <p className="mt-1 text-xs text-muted">
          Completed trades, from opening a position to fully closing it. After fees, before funding.
          {d.truncated && " Hyperliquid only shares the latest 2,000 fills, so older trades aren't counted here."}
        </p>
        <dl className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-6 gap-y-5">
          {([
            ["Trades", String(s.count), ""],
            ["Won", s.winRatePct == null ? "—" : fmtPct(s.winRatePct), ""],
            ["Won ÷ lost", s.profitFactor == null ? "—" : `${s.profitFactor.toFixed(2)}×`, s.profitFactor == null ? "" : tone(s.profitFactor - 1)],
            ["Average win", money(s.avgWinUsd), tone(s.avgWinUsd)],
            ["Average loss", money(s.avgLossUsd), tone(s.avgLossUsd)],
            ["Fees paid", money(s.count ? s.feesUsd : null), ""],
          ] as const).map(([k, v, c]) => (
            <div key={k}>
              <dt className="text-xs text-muted">{k}</dt>
              <dd className={`mt-1 text-xl font-bold tabular-nums ${c}`}>{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <Table
        title="Open positions"
        empty="No open positions."
        head={["Coin", "Side", "Size", "Entry", "Price now", "Value", "Profit", "On margin", "Liquidation", "Funding"]}
        rows={d.positions.map((p) => ({
          key: p.coin,
          cells: [
            <strong key="c">{p.coin}</strong>,
            <Side key="s" long={p.side === "long"}>{p.side} {p.leverage}×</Side>,
            fmtQty(p.size), fmtPrice(p.entryUsd), fmtPrice(p.markUsd), money(p.valueUsd), signed(p.pnlUsd),
            <span key="r" className={tone(p.roePct)}>{fmtPct(p.roePct, true)}</span>,
            p.liquidationUsd == null ? "—" : fmtPrice(p.liquidationUsd),
            signed(p.fundingUsd),
          ],
        }))}
      />

      {d.orders.length > 0 && (
        <Table
          title="Waiting orders"
          empty=""
          head={["Coin", "Side", "Type", "Size", "Price", "Placed"]}
          rows={d.orders.slice(0, 20).map((o) => ({
            key: o.id,
            cells: [<strong key="c">{o.coin}</strong>, <Side key="s" long={o.buy}>{o.buy ? "buy" : "sell"}</Side>, `${o.type}${o.reduceOnly ? ", closing" : ""}`, fmtQty(o.size), fmtPrice(o.priceUsd), when(o.placedAt)],
          }))}
        />
      )}

      {s.byCoin.length > 1 && (
        <Table
          title="By coin"
          empty=""
          head={["Coin", "Trades", "Won", "Net profit"]}
          rows={s.byCoin.map((c) => ({ key: c.coin, cells: [<strong key="c">{c.coin}</strong>, c.count, fmtPct(c.winRatePct), signed(c.netUsd)] }))}
        />
      )}

      <Table
        title="Recent trades"
        empty="No completed trades yet."
        head={["Coin", "Side", "Size", "Held", "Closed", "Fees", "Net profit"]}
        rows={d.trades.map((t, i) => ({
          key: `${t.coin}-${t.closedAt}-${i}`,
          cells: [
            <strong key="c">{t.coin}</strong>, <Side key="s" long={t.side === "long"}>{t.side}</Side>,
            money(t.sizeUsd), held(t.closedAt - t.openedAt), when(t.closedAt), money(t.feesUsd), signed(t.netUsd),
          ],
        }))}
      />

      {d.fills.length > 0 && (
        <details className={card}>
          <summary className={`${heading} cursor-pointer`}>Every fill (latest {d.fills.length})</summary>
          <ul className="mt-3 divide-y divide-foreground/5 text-sm tabular-nums">
            {d.fills.map((f) => (
              <li key={f.id} className="py-2 flex flex-wrap justify-between gap-x-4">
                <span><strong>{f.coin}</strong> {f.action} · {fmtQty(f.size)} at {fmtPrice(f.price)}</span>
                <span className="text-muted">{when(f.time)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
