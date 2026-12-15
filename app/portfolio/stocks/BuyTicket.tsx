"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { fmtMoney, fmtQty } from "@/lib/portfolio/format";
import { confirmBuy, reviewBuy, type ConfirmState, type ReviewState } from "./order-actions";

const input = "px-3 py-2 text-sm rounded-lg bg-surface-2/60 border border-foreground/10 focus:border-accent focus:outline-none";
const btn = "px-4 py-2 text-sm rounded-lg disabled:opacity-50";

function Review({ state, onBack }: { state: Extract<ReviewState, { step: "review" }>; onBack: () => void }) {
  const t = state.ticket;
  const [left, setLeft] = useState(90);
  const [result, setResult] = useState<ConfirmState | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    const tick = () => setLeft(Math.max(0, Math.round((t.expires - Date.now()) / 1000)));
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [t.expires]);

  if (result) {
    return (
      <div className="mt-4 space-y-3" role="status">
        <p className={`text-sm ${result.ok ? "text-gain" : "text-loss"}`}>{result.message}</p>
        <button onClick={onBack} className={`${btn} border border-foreground/10 text-muted hover:text-foreground`}>
          {result.done ? "New order" : "Back"}
        </button>
      </div>
    );
  }
  return (
    <div className="mt-4 space-y-4">
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
        {[
          ["Buy", t.symbol],
          ["Shares", fmtQty(t.shares)],
          ["Price now", fmtMoney(t.priceUsd)],
          ["Estimated cost", fmtMoney(t.shares * t.priceUsd)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="mt-1 font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-muted">Market order: you pay the price at the moment it fills, which can differ slightly.</p>
      {state.notes.map((n) => <p key={n} className="text-xs text-muted">{n}</p>)}
      <div className="flex flex-wrap items-center gap-3">
        <button
          disabled={pending || left === 0}
          onClick={() =>
            start(async () => {
              setResult(
                await confirmBuy(t.id).catch(() => ({
                  done: true, ok: false, message: "The connection dropped. Check your orders below and your Schwab account before trying again.",
                })),
              );
            })
          }
          className={`${btn} bg-accent text-white`}
        >
          {pending ? "Sending…" : `Buy ${t.symbol} for about ${fmtMoney(t.shares * t.priceUsd)}`}
        </button>
        <button disabled={pending} onClick={onBack} className={`${btn} text-muted hover:text-foreground`}>Cancel</button>
        <span className="text-xs text-muted tabular-nums">{left > 0 ? `Expires in ${left}s` : "Expired. Go back and review again."}</span>
      </div>
    </div>
  );
}

export default function BuyTicket({ enabled, limitUsd, leftTodayUsd, cashUsd }: { enabled: boolean; limitUsd: number; leftTodayUsd: number; cashUsd: number }) {
  const [state, action, pending] = useActionState<ReviewState, FormData>(reviewBuy, { step: "form" });
  const [closed, setClosed] = useState<string | null>(null);
  const reviewing = state.step === "review" && state.ticket.id !== closed;

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Buy</h2>
      {!enabled ? (
        <p className="mt-2 text-sm text-muted">Buying is switched off. Set <code className="font-mono">ORDERS_ENABLED</code> to 1 in Vercel to turn it on.</p>
      ) : reviewing ? (
        <Review key={state.ticket.id} state={state} onBack={() => setClosed(state.ticket.id)} />
      ) : (
        <>
          <p className="mt-2 text-sm text-muted">
            Cash {fmtMoney(cashUsd)} · up to {fmtMoney(limitUsd)} per order · {fmtMoney(leftTodayUsd)} left today. You confirm on the next step.
          </p>
          <form action={action} className="mt-4 flex flex-wrap items-center gap-2">
            <input name="symbol" required maxLength={8} aria-label="Ticker" placeholder="VOO" className={`${input} w-24 uppercase`} />
            <input name="amount" required inputMode="decimal" maxLength={12} aria-label="Amount in US dollars" placeholder="$50" className={`${input} w-28 tabular-nums`} />
            <input name="reason" maxLength={1000} aria-label="Why you're buying (optional)" placeholder="Why? (optional, goes in your journal)" className={`${input} flex-1 min-w-56`} />
            <button disabled={pending} className={`${btn} bg-accent text-white`}>{pending ? "Checking…" : "Review order"}</button>
          </form>
          {state.step === "form" && state.message && <p role="status" className="mt-3 text-sm text-loss">{state.message}</p>}
        </>
      )}
    </section>
  );
}
