"use client";

import { useState } from "react";
import type { DeskIdea, DeskOverview, DeskRow } from "@/lib/desk/types";
import Headlines from "../Headlines";
import NetWorth from "../NetWorth";
import { assetHref, go, href, useData } from "../store";
import { Go, money, percent, Show, tone, when, whole } from "../ui";

const FIVE_MINUTES = 5 * 60_000;
type Sort = "value" | "today";

/** Each line opens where that thing lives. */
export function homeOf(r: DeskRow): string {
  switch (r.kind) {
    case "cash": return href({ page: "cash" });
    case "bot": return href({ page: "bot" });
    // Schwab holds a few things without a chart or a buy page, like bonds.
    case "asset": return r.market === "stock" && !r.chartable ? href({ page: "orders" }) : assetHref(r.id);
    case "small": return href({ page: r.parts?.every((p) => p.wallet === "Schwab") ? "orders" : "crypto" });
    default: return href({ page: "crypto" }); // stablecoins and loans
  }
}

function Holdings({ o }: { o: DeskOverview }) {
  const [sort, setSort] = useState<Sort>("value");
  const rows = sort === "value" ? o.rows : [...o.rows].sort((a, b) => Math.abs(b.movePct ?? 0) - Math.abs(a.movePct ?? 0));
  const line = (key: string, name: string, value: number, move: number | null, to?: string) => (
    <tr key={key}>
      <th scope="row">{to ? <Go to={to}>{name}</Go> : <span>{name}</span>}</th>
      <td>{whole(value, o.currency)}</td>
      <td className={tone(move)}>{percent(move)}</td>
    </tr>
  );
  const head = (k: Sort, text: string) => (
    <th scope="col" aria-sort={sort === k ? "descending" : "none"}><button type="button" className="dk-sort" onClick={() => setSort(k)}>{text}</button></th>
  );
  return (
    <table className="dk-holdings">
      <thead><tr><th scope="col">What you own</th>{head("value", "Value")}{head("today", "Today")}</tr></thead>
      <tbody>{line("all", "Everything", o.net, o.movePct)}{rows.map((r) => line(r.id, r.name, r.value, r.movePct, homeOf(r)))}</tbody>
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
