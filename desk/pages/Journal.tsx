"use client";

import { useState } from "react";
import type { DeskJournal } from "@/lib/desk/types";
import { assetId, buyCostUsd, sinceBuyPct, type Buy } from "@/lib/journal/journal";
import { CURRENCIES } from "@/lib/portfolio/cash-shared";
import { fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { assetHref, refresh, send, useData, useQuery } from "../store";
import { Ask, Go, money, Save, Show, signed, tone } from "../ui";

const saved = () => refresh("journal", "asset");

function Fields({ b, market, symbol, today }: { b?: Buy; market?: string | null; symbol?: string | null; today: string }) {
  return (
    <div className="dk-fields">
      <label>Market<select name="market" defaultValue={b?.market ?? market ?? "crypto"}><option value="crypto">Crypto</option><option value="stock">Stock</option></select></label>
      <label>Ticker<input name="symbol" required maxLength={15} defaultValue={b?.symbol ?? symbol ?? ""} placeholder="BTC" autoCapitalize="characters" /></label>
      <label>Date<input name="date" type="date" required max={today} defaultValue={b?.date ?? today} /></label>
      <label>How much<input name="qty" required inputMode="decimal" defaultValue={b?.qty} placeholder="0.01" /></label>
      <label>Price for each<input name="price" required inputMode="decimal" defaultValue={b?.price} placeholder="45,000" /></label>
      <label>Total fees<input name="fees" inputMode="decimal" defaultValue={b?.fees || undefined} placeholder="0" /></label>
      <label>Currency<select name="currency" defaultValue={b?.currency ?? "USD"}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      <label className="dk-full">Why are you buying?<textarea name="thesis" rows={3} maxLength={1000} defaultValue={b?.thesis} placeholder="Claude compares this with what happened, in your weekly and monthly briefs" /></label>
    </div>
  );
}

function Entry({ b, d }: { b: Buy; d: DeskJournal }) {
  const [editing, setEditing] = useState(false);
  const since = sinceBuyPct(b, d.prices[assetId(b.market, b.symbol)]);
  if (editing) {
    return (
      <div className="dk-item dk-block">
        <Save to="journal" button="Save" also={{ id: b.id }} onSaved={() => { setEditing(false); saved(); }}><Fields b={b} today={d.today} /></Save>
        <button type="button" className="dk-link" onClick={() => setEditing(false)}>Cancel</button>
      </div>
    );
  }
  return (
    <div className="dk-item dk-top-aligned">
      <div className="dk-grow">
        <b><Go to={assetHref(`${b.market}:${b.symbol}`)}>{b.symbol}</Go> {fmtQty(b.qty)} at {fmtPrice(b.price, b.currency)}</b>
        <div className="dk-soft">{b.date}</div>
        {b.thesis && <p className="dk-thesis">{b.thesis}</p>}
      </div>
      <div className="dk-right">
        <b>{money(buyCostUsd(b) * d.perUsd, d.currency)}</b>
        {since != null && <div className={tone(since)}>{fmtPct(since, true)} since</div>}
        <div className="dk-links"><button type="button" className="dk-link" aria-label={`Change the ${b.symbol} buy from ${b.date}`} onClick={() => setEditing(true)}>Change</button>
          <Ask what={`Delete the ${b.symbol} buy from ${b.date}`} label="Delete" yes="Yes, delete it" run={async () => { const r = await send("act/journal-delete", { id: b.id }); if (r.ok) saved(); return r; }} /></div>
      </div>
    </div>
  );
}

function Totals({ d }: { d: DeskJournal }) {
  // Only assets with a live price, so cost and value stay comparable.
  const priced = d.costs.filter((c) => c.valueUsd != null);
  const cost = priced.reduce((a, c) => a + c.costUsd, 0);
  const pnl = priced.reduce((a, c) => a + c.pnlUsd!, 0);
  return (
    <>
      <div>
        <h1 className="dk-label">Profit or loss on logged buys</h1>
        <div className={`dk-figure ${tone(pnl) ?? ""}`}>{signed(pnl * d.perUsd, d.currency)}</div>
        <p className="dk-lead">You put in {money(cost * d.perUsd, d.currency)}, fees included, and it&apos;s worth {money((cost + pnl) * d.perUsd, d.currency)} now{cost > 0 && `, ${fmtPct((pnl / cost) * 100, true)}`}.</p>
      </div>
      <section>
        <h2>What you paid on average</h2>
        <div className="dk-scroll">
          <table className="dk-table dk-numbers">
            <thead><tr>{["Asset", "Amount", "Average cost", "Price now", "Put in", "Profit or loss"].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
            <tbody>{d.costs.map((c) => (
              <tr key={c.id}>
                <th scope="row"><Go to={assetHref(c.id)}>{c.symbol}</Go></th>
                <td>{fmtQty(c.qty)}</td><td>{fmtPrice(c.avgUsd)}</td><td>{c.priceUsd == null ? "Unknown" : fmtPrice(c.priceUsd)}</td><td>{money(c.costUsd * d.perUsd, d.currency)}</td>
                <td className={tone(c.pnlUsd)}>{c.pnlUsd == null ? "Unknown" : signed(c.pnlUsd * d.perUsd, d.currency)}{c.pnlPct != null && <small>{fmtPct(c.pnlPct, true)}</small>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="dk-soft dk-small">Only counts buys logged here, so it can differ from your wallets. Prices for each unit are in US dollars.</p>
      </section>
    </>
  );
}

export default function Journal() {
  const q = useQuery();
  const journal = useData<DeskJournal>("journal");
  const d = journal.data;
  return (
    <div className="dk-body dk-two">
      <main className="dk-main">
        <Show from={journal} what="your journal">
          {(x) => (
            <>
              {x.costs.length > 0 && <Totals d={x} />}
              <section>
                <h2>Every buy</h2>
                {x.buys.length === 0 ? <p className="dk-soft">Nothing logged yet. Add one here, or send your bot /bought 0.01 BTC 45000 and why you bought. Stocks you buy on this site are added for you.</p> : x.buys.map((b) => <Entry key={b.id} b={b} d={x} />)}
              </section>
            </>
          )}
        </Show>
      </main>
      <aside className="dk-aside dk-order" aria-label="Log a buy">
        {d && (
          <section>
            <h2>Log a buy</h2>
            <Save key={`${q.get("market")}${q.get("symbol")}`} to="journal" button="Log it" clear onSaved={saved}><Fields today={d.today} market={q.get("market")} symbol={q.get("symbol")} /></Save>
          </section>
        )}
      </aside>
    </div>
  );
}
