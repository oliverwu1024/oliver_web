"use client";

import { useMemo, useState } from "react";
import type { DeskIdea, DeskNews, DeskOverview, DeskRow } from "@/lib/desk/types";
import { chainName, fmtQty, KIND_LABEL } from "@/lib/portfolio/format";
import NetWorth from "../NetWorth";
import { go, href, useData, useQuery } from "../store";
import { ago, Choice, Go, money, percent, Show, signed, tone, when, whole } from "../ui";
import AssetView from "./Asset";

const FIVE_MINUTES = 5 * 60_000;
type Sort = "value" | "today";

function Holdings({ o, picked }: { o: DeskOverview; picked: string | null }) {
  const [sort, setSort] = useState<Sort>("value");
  const rows = sort === "value" ? o.rows : [...o.rows].sort((a, b) => Math.abs(b.movePct ?? 0) - Math.abs(a.movePct ?? 0));
  const line = (id: string | null, name: string, value: number, move: number | null) => (
    <tr key={id ?? "all"} aria-selected={picked === id}>
      <th scope="row"><Go to={href({ a: id ?? undefined })} current={picked === id}>{name}</Go></th>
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
      <tbody>{line(null, "Everything", o.net, o.movePct)}{rows.map((r) => line(r.id, r.name, r.value, r.movePct))}</tbody>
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

function News({ from, title }: { from: string; title: string }) {
  const news = useData<DeskNews[]>(from);
  return (
    <section>
      <h2>{title}</h2>
      <Show from={news} what="news">
        {(items) => items.length === 0 ? <p className="dk-soft">Nothing new in the last few days.</p> : (
          <ul className="dk-news">
            {items.map((n) => (
              <li key={n.url}>
                <a href={n.url} target="_blank" rel="noopener noreferrer nofollow">{n.title}</a>
                <span className="dk-soft">{[n.assets.join(", "), n.source, ago(n.time)].filter(Boolean).join(", ")}</span>
              </li>
            ))}
          </ul>
        )}
      </Show>
    </section>
  );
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

function Parts({ row, currency }: { row: DeskRow; currency: string }) {
  if (!row.parts?.length) return null;
  return (
    <section>
      <h2>Where it is</h2>
      <div className="dk-scroll">
        <table className="dk-table">
          <thead><tr><th scope="col">Holding</th><th scope="col">Place</th><th scope="col">Amount</th><th scope="col">Value</th></tr></thead>
          <tbody>
            {row.parts.map((p, i) => (
              <tr key={i}>
                <th scope="row">{p.symbol}{p.kind !== "wallet" && <span className="dk-soft"> {KIND_LABEL[p.kind]?.toLowerCase()}</span>}</th>
                <td>{[p.wallet, p.protocol ?? (p.chain && chainName(p.chain))].filter(Boolean).join(", ")}</td>
                <td>{row.kind === "bot" ? "" : fmtQty(p.qty)}</td>
                <td>{money(p.value, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const ABOUT: Partial<Record<DeskRow["kind"], string>> = {
  small: "Everything worth less than US$10, added together.",
  stables: "Coins that are meant to stay at one dollar.",
  debt: "Money you've borrowed against your crypto. It's taken off your net worth.",
  bot: "The balance in your bot's Hyperliquid account.",
};

/** Cash, stablecoins and the other lines that have no chart. */
function Plain({ row, o }: { row: DeskRow; o: DeskOverview }) {
  return (
    <>
      <div>
        <h1 className="dk-label">{row.name}</h1>
        <div className="dk-figure">{money(row.value, o.currency)}</div>
        {row.move != null && <p className="dk-lead"><span className={tone(row.move)}>{signed(row.move, o.currency)}</span> in the last day</p>}
        {ABOUT[row.kind] && <p className="dk-lead">{ABOUT[row.kind]}</p>}
      </div>
      {row.kind === "cash" && (
        <section>
          <table className="dk-table">
            <thead><tr><th scope="col">Account</th><th scope="col">Balance</th><th scope="col">In {o.currency}</th></tr></thead>
            <tbody>{o.cash.map((a) => <tr key={a.id}><th scope="row">{a.name}</th><td>{money(a.amount, a.currency)}</td><td>{a.value == null ? "No exchange rate" : money(a.value, o.currency)}</td></tr>)}</tbody>
          </table>
          <p><Go to={href({ page: "cash" })}>Change your cash accounts</Go></p>
        </section>
      )}
      {row.kind === "bot" && <p><Go to={href({ page: "bot" })}>See how the bot is doing</Go></p>}
      {row.kind === "asset" && row.qty != null && <p className="dk-soft">You hold {fmtQty(row.qty)}. There&apos;s no price chart for this kind of holding.</p>}
      <Parts row={row} currency={o.currency} />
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
              <button key={`${i.market}:${i.symbol}`} type="button" className="dk-idea" onClick={() => go(href({ a: `${i.market}:${i.symbol}` }))}>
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

function Finder() {
  const [text, setText] = useState("");
  const [market, setMarket] = useState<"stock" | "crypto">("stock");
  return (
    <form className="dk-find" onSubmit={(e) => {
      e.preventDefault();
      const s = text.trim().toUpperCase();
      if (!s) return;
      go(href({ a: `${market}:${s}` }));
      setText("");
    }}>
      <label htmlFor="dk-find">Look up anything</label>
      <input id="dk-find" value={text} onChange={(e) => setText(e.target.value)} placeholder={market === "stock" ? "Ticker, like MSFT" : "Ticker, like LINK"} autoComplete="off" maxLength={15} />
      <Choice label="Market" value={market} options={[["stock", "Stock"], ["crypto", "Crypto"]]} onPick={setMarket} />
    </form>
  );
}

/** "crypto:BTC" names any asset, owned or not. */
export function parseAsset(id: string | null) {
  const m = id?.match(/^(crypto|stock):([A-Z0-9.\-]{1,15})$/i);
  return m ? { market: m[1].toLowerCase() as "crypto" | "stock", symbol: m[2].toUpperCase() } : null;
}

export default function Desk() {
  const overview = useData<DeskOverview>("overview", FIVE_MINUTES);
  const picked = useQuery().get("a");
  const row = useMemo(() => overview.data?.rows.find((r) => r.id === picked), [overview.data, picked]);
  const asset = row && row.kind !== "asset" ? null : row?.chartable === false ? null : parseAsset(picked);

  return (
    <div className="dk-body" data-picked={picked ? "" : undefined}>
      <aside className="dk-side" aria-label="Holdings">
        <Show from={overview} what="your holdings">{(o) => <Holdings o={o} picked={picked} />}</Show>
        <Finder />
      </aside>
      {asset ? (
        <AssetView key={picked} {...asset} row={row} currency={overview.data?.currency ?? "USD"} coming={overview.data && <Coming o={overview.data} />} news={<News from={`news?market=${asset.market}&symbol=${encodeURIComponent(asset.symbol)}`} title={`News on ${asset.symbol}`} />}>
          {row && <Parts row={row} currency={overview.data!.currency} />}
        </AssetView>
      ) : (
        <>
          <main className="dk-main">
            {picked && <Go to="/desk" className="dk-back">Back to everything</Go>}
            <Show from={overview} what="your portfolio">
              {(o) => (
                <>
                  {o.notices.length > 0 && <div className="dk-note">{o.notices.map((n) => <p key={n}>{n}</p>)}{o.schwab === "expired" && <Go to={href({ page: "orders" })}>Sign in to Schwab</Go>}</div>}
                  {row ? <Plain row={row} o={o} /> : picked ? <p>You don&apos;t hold that any more.</p> : <Everything o={o} />}
                </>
              )}
            </Show>
          </main>
          {!picked && <div className="dk-main dk-later"><News from="news" title="News on what you own" /></div>}
          <aside className="dk-aside" aria-label="What's next"><Ideas />{overview.data && <Coming o={overview.data} />}</aside>
        </>
      )}
    </div>
  );
}
