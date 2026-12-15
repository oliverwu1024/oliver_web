"use client";

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { assetId, buyCostUsd, sinceBuyPct, type Buy } from "@/lib/journal/journal";
import { CURRENCIES, type ActionState } from "@/lib/portfolio/cash-shared";
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { deleteBuy, saveBuy } from "./actions";

const input =
  "w-full px-3 py-2 text-sm rounded-lg bg-surface-2/60 border border-foreground/10 focus:border-accent focus:outline-none";
const btn = "px-3 py-2 text-sm rounded-lg transition-colors disabled:opacity-50";
const label = "text-xs text-muted space-y-1";

export interface Prefill {
  market?: string;
  symbol?: string;
}

function Fields({ b, prefill, today }: { b?: Buy; prefill?: Prefill; today: string }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
      <label className={label}>
        <span>Market</span>
        <select name="market" defaultValue={b?.market ?? prefill?.market ?? "crypto"} className={input}>
          <option value="crypto">Crypto</option>
          <option value="stock">Stock</option>
        </select>
      </label>
      <label className={label}>
        <span>Ticker *</span>
        <input name="symbol" required maxLength={15} defaultValue={b?.symbol ?? prefill?.symbol} placeholder="BTC" className={`${input} uppercase`} />
      </label>
      <label className={label}>
        <span>Date *</span>
        <input name="date" type="date" required max={today} defaultValue={b?.date ?? today} className={input} />
      </label>
      <label className={label}>
        <span>Quantity *</span>
        <input name="qty" required inputMode="decimal" defaultValue={b?.qty} placeholder="0.01" className={`${input} tabular-nums`} />
      </label>
      <label className={label}>
        <span>Price per unit *</span>
        <input name="price" required inputMode="decimal" defaultValue={b?.price} placeholder="45,000" className={`${input} tabular-nums`} />
      </label>
      <label className={label}>
        <span>Total fees</span>
        <input name="fees" inputMode="decimal" defaultValue={b?.fees || undefined} placeholder="0" className={`${input} tabular-nums`} />
      </label>
      <label className={label}>
        <span>Currency</span>
        <select name="currency" defaultValue={b?.currency ?? "USD"} className={input}>
          {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      <label className={`${label} col-span-full`}>
        <span>Why are you buying?</span>
        <textarea
          name="thesis"
          rows={2}
          maxLength={1000}
          defaultValue={b?.thesis}
          placeholder="Claude reviews this against what happened in your weekly and monthly briefs"
          className={input}
        />
      </label>
    </div>
  );
}

function Status({ state }: { state: ActionState }) {
  if (!state.message) return null;
  return <p role="status" className={`text-sm ${state.ok ? "text-gain" : "text-loss"}`}>{state.message}</p>;
}

function AddForm({ today, prefill }: { today: string; prefill?: Prefill }) {
  const [state, action, pending] = useActionState(saveBuy, { ok: true });
  return (
    <form action={action} className="p-6 rounded-2xl bg-surface border border-foreground/5 space-y-4">
      <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Log a buy</h2>
      <Fields today={today} prefill={prefill} />
      <div className="flex items-center gap-4">
        <button disabled={pending} className={`${btn} bg-accent text-white hover:opacity-90`}>{pending ? "Saving…" : "Log buy"}</button>
        <Status state={state} />
      </div>
    </form>
  );
}

function EditRow({ b, today, onDone }: { b: Buy; today: string; onDone: () => void }) {
  const [state, action, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const res = await saveBuy(prev, fd);
    if (res.ok) onDone();
    return res;
  }, { ok: true });
  return (
    <li className="p-4 rounded-xl bg-surface-2/40 border border-accent/30">
      <form action={action} className="space-y-3">
        <input type="hidden" name="id" value={b.id} />
        <Fields b={b} today={today} />
        <div className="flex items-center gap-2">
          <button disabled={pending} className={`${btn} bg-accent text-white hover:opacity-90`}>{pending ? "Saving…" : "Save"}</button>
          <button type="button" onClick={onDone} className={`${btn} text-muted hover:text-foreground`}>Cancel</button>
          <Status state={state} />
        </div>
      </form>
    </li>
  );
}

function ViewRow({ b, price, currency, perUsd, onEdit }: { b: Buy; price?: number; currency: string; perUsd: number; onEdit: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const since = sinceBuyPct(b, price);
  return (
    <li className="p-4 rounded-xl bg-surface-2/40 border border-foreground/5 flex flex-wrap items-start gap-x-6 gap-y-2">
      <div className="min-w-0 flex-1 basis-60">
        <div className="text-sm">
          <Link href={`/portfolio/markets/${b.market}/${encodeURIComponent(b.symbol)}`} className="font-semibold hover:text-accent">{b.symbol}</Link>{" "}
          <span className="tabular-nums">{fmtQty(b.qty)} at {fmtPrice(b.price, b.currency)}</span>
        </div>
        <div className="text-xs text-muted">{b.date}</div>
        {b.thesis && <p className="mt-1 text-sm text-muted whitespace-pre-wrap break-words">{b.thesis}</p>}
      </div>
      <div className="text-right tabular-nums">
        <div className="font-semibold">{fmtMoney(buyCostUsd(b) * perUsd, currency)}</div>
        {since != null && <div className={`text-xs ${since >= 0 ? "text-gain" : "text-loss"}`}>{fmtPct(since, true)} since</div>}
      </div>
      <div className="flex gap-1">
        {confirming ? (
          <>
            <button
              disabled={pending}
              onClick={() => start(async () => {
                const res = await deleteBuy(b.id);
                if (!res.ok) setError(res.message);
              })}
              className={`${btn} bg-loss text-white`}
            >
              {pending ? "Deleting…" : "Confirm delete"}
            </button>
            <button onClick={() => setConfirming(false)} className={`${btn} text-muted hover:text-foreground`}>Cancel</button>
          </>
        ) : (
          <>
            <button onClick={onEdit} aria-label={`Edit ${b.symbol} buy from ${b.date}`} className={`${btn} text-muted hover:text-foreground`}>Edit</button>
            <button onClick={() => setConfirming(true)} aria-label={`Delete ${b.symbol} buy from ${b.date}`} className={`${btn} text-muted hover:text-loss`}>Delete</button>
          </>
        )}
      </div>
      {error && <p className="w-full text-sm text-loss">{error}</p>}
    </li>
  );
}

export default function JournalManager({
  buys, prices, today, prefill, currency, perUsd,
}: {
  buys: Buy[];
  prices: Record<string, number>;
  today: string;
  prefill?: Prefill;
  currency: string;
  perUsd: number;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <>
      {/* Remounts when the list grows, which clears the fields. */}
      <AddForm key={buys.length} today={today} prefill={prefill} />
      <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider mb-4">
          Buys <span className="text-foreground/60">({buys.length})</span>
        </h2>
        {buys.length === 0 ? (
          <p className="text-sm text-muted">
            Nothing logged yet. Add a buy above, or send your bot <code className="font-mono">/bought 0.01 BTC 45000 why I bought</code>.
          </p>
        ) : (
          <ul className="space-y-3">
            {buys.map((b) =>
              editing === b.id ? (
                <EditRow key={b.id} b={b} today={today} onDone={() => setEditing(null)} />
              ) : (
                <ViewRow key={b.id} b={b} price={prices[assetId(b.market, b.symbol)]} currency={currency} perUsd={perUsd} onEdit={() => setEditing(b.id)} />
              ),
            )}
          </ul>
        )}
      </section>
    </>
  );
}
