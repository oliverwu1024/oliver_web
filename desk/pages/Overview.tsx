"use client";

import { useState } from "react";
import type { DeskIdea, DeskOverview, DeskRow } from "@/lib/desk/types";
import { arrange } from "@/lib/desk/stock-order";
import Headlines from "../Headlines";
import NetWorth from "../NetWorth";
import { assetHref, go, href, useData } from "../store";
import { Go, money, percent, Show, tone, when, whole } from "../ui";

const FIVE_MINUTES = 5 * 60_000;
/** Each line opens where that thing lives. */
export function homeOf(r: DeskRow): string {
  switch (r.kind) {
    case "cash": return href({ page: "cash" });
    case "bot": return href({ page: "bot" });
    // Schwab holds a few things without a chart or a buy page, like bonds.
    case "asset": return r.market === "stock" && !r.chartable ? href({ page: "orders" }) : assetHref(r.id);
    case "stables": return assetHref(r.id);
    default: return href({ page: "crypto" }); // loans
  }
}

interface Part {
  title: string;
  rows: DeskRow[];
}

/** Everything owned, in the owner's order: ETFs, stocks, coins, stablecoins, cash. What is empty is left out. */
export function inParts(o: Pick<DeskOverview, "rows" | "order">): Part[] {
  const of = (...kinds: DeskRow["kind"][]) => o.rows.filter((r) => kinds.includes(r.kind));
  const stocks = of("asset").filter((r) => r.market === "stock").map((r) => ({ ...r, symbol: r.symbol!, etf: !!r.etf }));
  const { companies, etfs } = arrange(stocks, o.order);
  return [
    { title: "ETFs", rows: etfs },
    { title: "Stocks", rows: companies },
    { title: "Crypto", rows: of("asset").filter((r) => r.market === "crypto") },
    { title: "Stablecoins", rows: of("stables") },
    { title: "Cash", rows: of("cash") },
    { title: "Trading bot", rows: of("bot") },
    { title: "Loans", rows: of("debt") },
  ].filter((p) => p.rows.length > 0);
}

/** A part's value and move. Parts with nothing that moves, like cash, have no move. */
export function total(rows: DeskRow[]): { value: number; movePct: number | null } {
  const value = rows.reduce((n, r) => n + r.value, 0);
  const moved = rows.filter((r) => r.move != null);
  const move = moved.reduce((n, r) => n + r.move!, 0);
  const before = value - move;
  return { value, movePct: moved.length && before !== 0 ? (move / Math.abs(before)) * 100 : null };
}

type Sort = "mine" | "value" | "today";

function Holdings({ o }: { o: DeskOverview }) {
  const [sort, setSort] = useState<Sort>("mine");
  const by = { mine: null, value: (r: DeskRow) => r.value, today: (r: DeskRow) => Math.abs(r.movePct ?? 0) }[sort];
  const sorted = (rows: DeskRow[]) => (by ? [...rows].sort((a, b) => by(b) - by(a)) : rows);
  const numbers = (value: number, move: number | null) => <><td>{Math.abs(value) < 10 ? money(value, o.currency) : whole(value, o.currency)}</td><td className={tone(move)}>{percent(move)}</td></>;
  // A second click goes back to the owner's order.
  const head = (k: Sort, text: string) => (
    <th scope="col" aria-sort={sort === k ? "descending" : "none"}><button type="button" className="dk-sort" onClick={() => setSort(sort === k ? "mine" : k)}>{text}</button></th>
  );
  return (
    <table className="dk-holdings">
      <thead><tr><th scope="col">What you own</th>{head("value", "Value")}{head("today", "Today")}</tr></thead>
      <tbody><tr className="dk-part"><th scope="row"><span>Everything</span></th>{numbers(o.net, o.movePct)}</tr></tbody>
      {inParts(o).map(({ title, rows }) => {
        const t = total(rows);
        // Cash, the bot and loans are one line each, so the heading is the line.
        const alone = rows.length === 1 && rows[0].name === title ? rows[0] : null;
        return (
          <tbody key={title}>
            <tr className="dk-part"><th scope="row">{alone ? <Go to={homeOf(alone)}>{title}</Go> : <span>{title}</span>}</th>{numbers(t.value, t.movePct)}</tr>
            {!alone && sorted(rows).map((r) => (
              <tr key={r.id}><th scope="row"><Go to={homeOf(r)}>{r.market === "stock" ? <abbr title={r.name}>{r.symbol}</abbr> : r.name}</Go></th>{numbers(r.value, r.movePct)}</tr>
            ))}
          </tbody>
        );
      })}
    </table>
  );
}

const list = (names: string[]) => names.join(" and ");

export function daySentence(o: DeskOverview): string {
  if (Math.abs(o.move) < 0.005) return "Prices haven't moved your total today.";
  const pct = o.movePct == null ? "" : `, or ${Math.abs(o.movePct).toFixed(2)}%`;
  const who = o.movers.length ? ` ${list(o.movers)} did most of that.` : "";
  return `Prices moved you ${o.move < 0 ? "down" : "up"} ${money(Math.abs(o.move), o.currency)} in the last day${pct}.${who}`;
}

function Everything({ o }: { o: DeskOverview }) {
  return (
    <>
      <NetWorth o={o} sentence={daySentence(o)} />
      {o.classes.length > 0 && (
        <section aria-label="How it is invested">
          <div className="dk-bar" aria-hidden>{o.classes.map((c) => <div key={c.key} style={{ flexGrow: c.pct, background: `var(--dk-${c.key})` }} />)}</div>
          <ul className="dk-key">
            {o.classes.map((c) => <li key={c.key}><i style={{ background: `var(--dk-${c.key})` }} />{c.label} {c.pct.toFixed(0)}% <span className="dk-soft">{whole(c.value, o.currency)}</span></li>)}
          </ul>
        </section>
      )}
    </>
  );
}

function Ideas() {
  const ideas = useData<DeskIdea[]>("ideas");
  return (
    <section>
      <h2>Worth considering</h2>
      <Show from={ideas} what="buying ideas">
        {(all) => all.length === 0 ? <p className="dk-soft">Nothing to score yet.</p> : (
          <>
            {all.map((i) => (
              <button key={`${i.market}:${i.symbol}`} type="button" className="dk-idea" onClick={() => go(assetHref(`${i.market}:${i.symbol}`))}>
                <span className="dk-score">{i.score}</span>
                <span><b>{i.name}</b><span className="dk-soft">{i.zone}. {i.text}</span></span>
              </button>
            ))}
            <p className="dk-soft dk-small">Dip score from 0 to 100. Higher means a bigger dip. A starting point, not financial advice.</p>
          </>
        )}
      </Show>
    </section>
  );
}

function Coming({ o }: { o: DeskOverview }) {
  return (
    <section>
      <h2>Coming up</h2>
      {o.coming.map((e) => <div key={`${e.t}${e.text}`}><b>{when(e.t)}</b><div className="dk-soft">{e.text}</div></div>)}
      <p><Go to={href({ page: "orders" })}>All orders</Go></p>
    </section>
  );
}

/** How everything is going. Nothing opens here: each thing has its own page. */
export default function Overview() {
  const overview = useData<DeskOverview>("overview", FIVE_MINUTES);
  return (
    <div className="dk-body">
      <aside className="dk-side" aria-label="Holdings">
        <Show from={overview} what="your holdings">{(o) => <Holdings o={o} />}</Show>
      </aside>
      <main className="dk-main">
        <Show from={overview} what="your portfolio">
          {(o) => (
            <>
              {o.notices.length > 0 && <div className="dk-note">{o.notices.map((n) => <p key={n}>{n}</p>)}{o.schwab === "expired" && <Go to={href({ page: "orders" })}>Sign in to Schwab</Go>}</div>}
              <Everything o={o} />
            </>
          )}
        </Show>
      </main>
      <div className="dk-main dk-later"><Headlines from="news" title="News on what you own" /></div>
      <aside className="dk-aside" aria-label="What's next"><Ideas />{overview.data && <Coming o={overview.data} />}</aside>
    </div>
  );
}
