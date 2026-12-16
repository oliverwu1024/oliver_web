"use client";

import { useState, type ReactNode } from "react";
import type { DeskBot } from "@/lib/desk/types";
import type { BotData } from "@/lib/hyperliquid/load";
import type { Period } from "@/lib/hyperliquid/stats";
import { fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import Line from "../Line";
import { useData } from "../store";
import { Choice, money, Show, signed, tone, when } from "../ui";

const PERIODS: [Period, string][] = [["day", "Day"], ["week", "Week"], ["month", "Month"], ["allTime", "All"]];
const DURING: Record<Period, string> = { day: "in the last day", week: "in the last week", month: "in the last month", allTime: "since it started" };

export function held(ms: number) {
  const m = Math.round(ms / 60_000);
  return m < 1 ? "under a minute" : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${(m / 1440).toFixed(1)} days`;
}

function Table({ title, head, rows, empty }: { title: string; head: string[]; rows: ReactNode[][]; empty: string }) {
  return (
    <section>
      <h2>{title}</h2>
      {rows.length === 0 ? <p className="dk-soft">{empty}</p> : (
        <div className="dk-scroll"><table className="dk-table dk-numbers">
          <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>{rows.map((cells, i) => <tr key={i}>{cells.map((c, j) => (j ? <td key={j}>{c}</td> : <th key={j} scope="row"><b>{c}</b></th>))}</tr>)}</tbody>
        </table></div>
      )}
    </section>
  );
}

function Performance({ b, d, cash, change }: { b: BotData; d: DeskBot; cash: (v: number) => string; change: (v: number) => string }) {
  const [period, setPeriod] = useState<Period>("month");
  const [show, setShow] = useState<"pnl" | "value">("pnl");
  const [at, setAt] = useState<number | null>(null);
  const p = b.performance[period];
  const points = p[show].map(([t, v]) => ({ t, v }));
  const here = at == null ? undefined : points[at];
  const text = (v: number) => (show === "pnl" ? change(v) : cash(v));
  return (
    <section>
      <div className="dk-controls">
        <Choice label="Period" value={period} options={PERIODS} onPick={(x) => { setPeriod(x); setAt(null); }} />
        <Choice label="What to show" value={show} options={[["pnl", "Profit"], ["value", "Balance"]]} onPick={(x) => { setShow(x); setAt(null); }} />
      </div>
      <p>{here ? <><b>{text(here.v)}</b> <span className="dk-soft">{when(here.t)}</span></> : <><b className={tone(p.pnlUsd)}>{change(p.pnlUsd)}</b> <span className="dk-soft">{DURING[period]}</span></>}</p>
      {points.length < 2 ? <p className="dk-soft">The line starts once there is some history.</p> : <Line points={points.map((x) => ({ t: x.t, v: x.v * d.perUsd }))} base={show === "pnl" ? 0 : points[0].v * d.perUsd} currency={d.currency} onPoint={setAt} label={show === "pnl" ? "Profit over time" : "Balance over time"} />}
      <dl className="dk-held dk-plain">
        <div><dt>Return</dt><dd className={tone(p.returnPct)}>{p.returnPct == null ? "None yet" : fmtPct(p.returnPct, true)}</dd></div>
        <div><dt>Worst drop</dt><dd>{p.maxDrawdownPct == null ? "None yet" : fmtPct(p.maxDrawdownPct, true)}</dd></div>
        <div><dt>Traded</dt><dd>{cash(p.volumeUsd)}</dd></div>
      </dl>
    </section>
  );
}

function Account({ b, d }: { b: BotData; d: DeskBot }) {
  const cash = (v: number) => money(v * d.perUsd, d.currency);
  const change = (v: number) => signed(v * d.perUsd, d.currency);
  const gain = (v: number) => <span className={tone(v)}>{change(v)}</span>;
  const side = (long: boolean, text: string) => <span className={long ? "dk-up" : "dk-down"}>{text}</span>;
  const open = b.positions.reduce((a, p) => a + p.pnlUsd, 0);
  const s = b.stats;
  return (
    <>
      <div className="dk-beside">
      <div className="dk-beside-first">
      <div>
        <h1 className="dk-label">Trading bot</h1>
        <div className="dk-figure">{cash(b.accountUsd)}</div>
        <p className="dk-lead">{change(b.performance.day.pnlUsd)} today, {change(b.performance.month.pnlUsd)} in 30 days and {change(b.performance.allTime.pnlUsd)} since it started.</p>
        <p className="dk-soft dk-small">{b.label} on Hyperliquid, wallet ending {b.addressEnd}. This page can only read it.</p>
      </div>
      {b.unused && <p className="dk-note">Nothing has happened on this account yet. This page fills in by itself once the bot has money on Hyperliquid and starts trading. If it&apos;s already running, check that it trades from this wallet.</p>}
      <Performance b={b} d={d} cash={cash} change={change} />
      </div>
      <div className="dk-beside-side">
        <section>
          <h2>How it trades</h2>
          <dl className="dk-facts">
            <div><dt>Finished trades</dt><dd>{s.count}</dd></div>
            <div><dt>Won</dt><dd>{s.winRatePct == null ? "None yet" : fmtPct(s.winRatePct)}</dd></div>
            <div><dt>Won for each $1 lost</dt><dd className={s.profitFactor == null ? undefined : tone(s.profitFactor - 1)}>{s.profitFactor == null ? "No losses yet" : `$${s.profitFactor.toFixed(2)}`}</dd></div>
            <div><dt>Average win</dt><dd>{s.avgWinUsd == null ? "None yet" : gain(s.avgWinUsd)}</dd></div>
            <div><dt>Average loss</dt><dd>{s.avgLossUsd == null ? "None yet" : gain(s.avgLossUsd)}</dd></div>
            <div><dt>Fees paid</dt><dd>{cash(s.feesUsd)}</dd></div>
            <div><dt>Funding, 7 days</dt><dd>{gain(b.fundingUsd)}</dd></div>
            <div><dt>Open positions</dt><dd>{b.positions.length ? gain(open) : "None"}</dd></div>
          </dl>
          <p className="dk-soft dk-small">Trades count from opening a position until it&apos;s fully closed, after fees and before funding.{b.truncated && " Hyperliquid only shares the latest 2,000 fills, so older trades aren't counted."}</p>
        </section>
        {s.byCoin.length > 1 && <Table title="By coin" empty="" head={["Coin", "Trades", "Won", "Net profit"]} rows={s.byCoin.map((c) => [c.coin, c.count, fmtPct(c.winRatePct), gain(c.netUsd)])} />}
      </div>
      <div className="dk-beside-rest">
        <Table title="Open positions" empty="Nothing open." head={["Coin", "Side", "Size", "Entry", "Price now", "Value", "Profit", "On margin", "Liquidation", "Funding"]}
          rows={b.positions.map((p) => [p.coin, side(p.side === "long", `${p.side} ${p.leverage}×`), fmtQty(p.size), fmtPrice(p.entryUsd), fmtPrice(p.markUsd), cash(p.valueUsd), gain(p.pnlUsd), <span key="r" className={tone(p.roePct)}>{fmtPct(p.roePct, true)}</span>, p.liquidationUsd == null ? "None" : fmtPrice(p.liquidationUsd), gain(p.fundingUsd)])} />
        {b.orders.length > 0 && <Table title="Waiting orders" empty="" head={["Coin", "Side", "Type", "Size", "Price", "Placed"]} rows={b.orders.slice(0, 20).map((o) => [o.coin, side(o.buy, o.buy ? "buy" : "sell"), `${o.type}${o.reduceOnly ? ", closing" : ""}`, fmtQty(o.size), fmtPrice(o.priceUsd), when(o.placedAt)])} />}
        <Table title="Recent trades" empty="No finished trades yet." head={["Coin", "Side", "Size", "Held for", "Closed", "Fees", "Net profit"]}
          rows={b.trades.map((t) => [t.coin, side(t.side === "long", t.side), cash(t.sizeUsd), held(t.closedAt - t.openedAt), when(t.closedAt), cash(t.feesUsd), gain(t.netUsd)])} />
        {b.fills.length > 0 && (
          <details className="dk-more"><summary>Every fill, latest {b.fills.length}</summary>
            <Table title="Fills" empty="" head={["Coin", "What", "Size", "Price", "When"]} rows={b.fills.map((f) => [f.coin, f.action, fmtQty(f.size), fmtPrice(f.price), when(f.time)])} />
          </details>
        )}
      </div>
      </div>
    </>
  );
}

export default function Bot() {
  const bot = useData<DeskBot>("bot", 60_000);
  return (
    <div className="dk-body dk-one">
      <main className="dk-main">
        <Show from={bot} what="your bot">
          {(d) => d.bot ? <Account b={d.bot} d={d} /> : <div><h1 className="dk-say">No bot wallet yet</h1><p className="dk-lead">This page follows the wallet labelled &ldquo;tradebot&rdquo; in your wallet settings. Only its address is used, never a key.</p></div>}
        </Show>
      </main>
    </div>
  );
}
