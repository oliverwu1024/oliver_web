"use client";

import { useState } from "react";
import type { DeskCash } from "@/lib/desk/types";
import { ACCOUNT_TYPES, CURRENCIES, type CashRow } from "@/lib/portfolio/cash-shared";
import { refresh, send, useData } from "../store";
import { Ask, day, money, Save, Show } from "../ui";

const saved = () => refresh("cash", "overview", "radar", "ideas");

function Fields({ a }: { a?: CashRow }) {
  return (
    <div className="dk-fields">
      <label>Bank<input name="bank" required maxLength={60} defaultValue={a?.bank} placeholder="CommBank" /></label>
      <label>Account name (optional)<input name="name" maxLength={60} defaultValue={a?.name} placeholder="NetBank Saver" /></label>
      <label>Type<select name="type" defaultValue={a?.type ?? "Everyday"}>{ACCOUNT_TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
      <label>Currency<select name="currency" defaultValue={a?.currency ?? "AUD"}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      <label>Balance<input name="amount" required inputMode="decimal" defaultValue={a?.amount} placeholder="12,000" /></label>
      <label>Note (optional)<input name="note" maxLength={200} defaultValue={a?.note} /></label>
    </div>
  );
}

function Account({ a, d }: { a: CashRow; d: DeskCash }) {
  const [editing, setEditing] = useState(false);
  const name = [a.bank, a.name].filter(Boolean).join(", ");
  if (editing) {
    return (
      <div className="dk-item dk-block">
        <Save to="cash-save" button="Save" also={{ id: a.id }} onSaved={() => { setEditing(false); saved(); }}><Fields a={a} /></Save>
        <button type="button" className="dk-link" onClick={() => setEditing(false)}>Cancel</button>
      </div>
    );
  }
  return (
    <div className="dk-item dk-top-aligned">
      <div className="dk-grow">
        <b>{name}</b>
        <div className="dk-soft">{[a.type, a.note].filter(Boolean).join(", ")}</div>
        <div className="dk-soft dk-small">Updated {day(a.updatedAt)}</div>
      </div>
      <div className="dk-right">
        <b>{money(a.amount, a.currency)}</b>
        {a.currency !== d.currency && <div className="dk-soft">{a.valueUsd == null ? "No exchange rate" : `about ${money(a.valueUsd * d.perUsd, d.currency)}`}</div>}
        <div className="dk-links"><button type="button" className="dk-link" aria-label={`Change ${name}`} onClick={() => setEditing(true)}>Change</button>
          <Ask what={`Delete ${name}`} label="Delete" yes="Yes, delete it" run={async () => { const r = await send("act/cash-delete", { id: a.id }); if (r.ok) saved(); return r; }} /></div>
      </div>
    </div>
  );
}

/** Shares of the total, biggest first. Overdrawn accounts are left out. */
export function splitBy(accounts: CashRow[], key: "bank" | "type" | "currency"): { name: string; usd: number; pct: number }[] {
  const sums = new Map<string, number>();
  for (const a of accounts) if (a.valueUsd != null && a.valueUsd > 0) sums.set(a[key], (sums.get(a[key]) ?? 0) + a.valueUsd);
  const total = [...sums.values()].reduce((x, y) => x + y, 0);
  return [...sums].map(([name, usd]) => ({ name, usd, pct: (usd / total) * 100 })).sort((a, b) => b.usd - a.usd);
}

export default function Cash() {
  const cash = useData<DeskCash>("cash");
  return (
    <div className="dk-body dk-two">
      <main className="dk-main">
        <Show from={cash} what="your cash">
          {(d) => (
            <>
              {d.problem && <p className="dk-note">{d.problem}.</p>}
              <div><h1 className="dk-label">Cash</h1><div className="dk-figure">{money(d.totalUsd * d.perUsd, d.currency)}</div><p className="dk-soft">In {d.accounts.length} {d.accounts.length === 1 ? "account" : "accounts"}, not counting cash at Schwab</p></div>
              {d.accounts.length > 1 && (
                <div className="dk-split">
                  {([["bank", "By bank"], ["type", "By type"], ["currency", "By currency"]] as const).map(([k, title]) => (
                    <section key={k}><h2>{title}</h2>{splitBy(d.accounts, k).map((s) => (
                      <div key={s.name} className="dk-share"><span>{s.name}</span><span>{s.pct.toFixed(0)}%</span><i><b style={{ width: `${s.pct}%` }} /></i><small className="dk-soft">{money(s.usd * d.perUsd, d.currency)}</small></div>
                    ))}</section>
                  ))}
                </div>
              )}
              <section>
                <h2>Accounts</h2>
                {d.accounts.length === 0 && <p className="dk-soft">No accounts yet. Add your first one.</p>}
                {[...d.accounts].sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0)).map((a) => <Account key={a.id} a={a} d={d} />)}
              </section>
              <p className="dk-soft dk-small">Balances are encrypted before they&apos;re stored. Exchange rates are the European Central Bank&apos;s daily ones. Currencies it doesn&apos;t publish, like TWD, use <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener noreferrer">Rates By Exchange Rate API</a>.</p>
            </>
          )}
        </Show>
      </main>
      <aside className="dk-aside dk-order" aria-label="Add an account"><section><h2>Add an account</h2><Save to="cash-add" button="Add it" clear onSaved={saved}><Fields /></Save></section></aside>
    </div>
  );
}
