"use client";

import { useActionState } from "react";
import { fmtMoney } from "@/lib/portfolio/format";
import { previewBuy, type PreviewState } from "./actions";

const input = "px-3 py-2 text-sm rounded-lg bg-surface-2/60 border border-foreground/10 focus:border-accent focus:outline-none";

export default function PreviewForm({ limitUsd }: { limitUsd: number }) {
  const [state, action, pending] = useActionState<PreviewState, FormData>(previewBuy, { ok: false });
  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Preview a buy</h2>
      <p className="mt-2 text-sm text-muted max-w-2xl">
        Asks Schwab whether it would accept a market order for this amount. Nothing is bought. Up to {fmtMoney(limitUsd)} per order.
      </p>
      <form action={action} className="mt-4 flex flex-wrap items-center gap-2">
        <input name="symbol" required maxLength={8} aria-label="Ticker" placeholder="VOO" className={`${input} w-24 uppercase`} />
        <input name="amount" required inputMode="decimal" maxLength={12} aria-label="Amount in US dollars" placeholder="$5" className={`${input} w-28 tabular-nums`} />
        <button disabled={pending} className="px-4 py-2 text-sm rounded-lg bg-accent text-white disabled:opacity-50">
          {pending ? "Asking Schwab…" : "Preview order"}
        </button>
        {!state.ok && state.message && <p role="status" className="text-sm text-loss">{state.message}</p>}
      </form>

      {state.ok && (
        <div className="mt-5" role="status">
          <p className="text-sm">
            {state.symbol} at about {fmtMoney(state.priceUsd)} a share
          </p>
          {state.overCash && (
            <p className="mt-1 text-sm text-muted">
              This is more than your Schwab cash, so a refusal may only be about money. Check the message under each one.
            </p>
          )}
          <ul className="mt-3 divide-y divide-foreground/5">
            {state.checks.map((c) => (
              <li key={c.label} className="py-3 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium">{c.label}</span>
                  <span className={c.verdict === "accepted" ? "text-gain" : "text-loss"}>{c.verdict === "accepted" ? "Accepted" : "Refused"}</span>
                </div>
                {c.messages.map((m) => <p key={m} className="mt-1 text-muted break-words">{m}</p>)}
                <details className="mt-1 text-xs text-muted">
                  <summary className="cursor-pointer">Schwab&apos;s full reply (account details hidden)</summary>
                  <pre className="mt-2 p-3 rounded-lg bg-surface-2/60 overflow-x-auto max-h-80">{c.raw}</pre>
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
