"use client";

import { useActionState } from "react";
import type { Market } from "@/lib/market/types";
import { watch } from "../journal/actions";

/** Adds a ticker to the watchlist. With `symbol` it is a single button; without, it has a text field. */
export default function WatchForm({ market, symbol }: { market: Market; symbol?: string }) {
  const [state, action, pending] = useActionState(watch, { ok: true });
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="market" value={market} />
      {symbol ? (
        <input type="hidden" name="symbol" value={symbol} />
      ) : (
        <input
          name="symbol"
          required
          maxLength={15}
          aria-label="Ticker to watch"
          placeholder={market === "stock" ? "NVDA" : "LINK"}
          className="w-28 px-3 py-1.5 text-sm rounded-lg bg-surface-2/60 border border-foreground/10 uppercase"
        />
      )}
      <button
        disabled={pending}
        className="text-xs font-mono px-3 py-1.5 rounded-md border border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30 disabled:opacity-50"
      >
        {pending ? "Adding…" : "+ Watch"}
      </button>
      {state.message && !state.ok && <p role="status" className="text-xs text-loss">{state.message}</p>}
    </form>
  );
}
