"use client";

import { useActionState, useState } from "react";
import { CASH_KEY, type DriftRow } from "@/lib/analysis/allocation";
import type { ActionState } from "@/lib/portfolio/cash-shared";
import { fmtMoney } from "@/lib/portfolio/format";
import { updateTargets } from "./actions";

interface Row {
  id: number;
  key: string;
  pct: string;
}

const inputCls =
  "text-sm font-mono px-2 py-1 rounded-md bg-surface-2/60 border border-foreground/10 text-foreground";

export default function TargetsEditor({
  drift,
  currency,
  perUsd,
}: {
  drift: DriftRow[];
  currency: string;
  perUsd: number;
}) {
  const saved = drift.filter((d) => d.targetPct != null);
  const initial: Row[] = (saved.length ? saved : []).map((d, i) => ({ id: i, key: d.key, pct: String(d.targetPct) }));
  const [rows, setRows] = useState<Row[]>(initial);
  const [nextId, setNextId] = useState(initial.length);
  const [state, action, pending] = useActionState<ActionState, FormData>(updateTargets, { ok: false });

  const total = rows.reduce((a, r) => a + (Number(r.pct) || 0), 0);
  const byKey = new Map(drift.map((d) => [d.key, d]));

  const useCurrentMix = () => {
    const held = drift.filter((d) => d.valueUsd > 0);
    // Round to whole %, then fix the rounding remainder on the largest position.
    const mix = held.map((d, i) => ({ id: i, key: d.key, pct: Math.round(d.currentPct) }));
    const diff = 100 - mix.reduce((a, r) => a + r.pct, 0);
    if (mix.length) mix.reduce((a, b) => (b.pct > a.pct ? b : a)).pct += diff;
    setRows(mix.filter((r) => r.pct > 0).map((r) => ({ ...r, pct: String(r.pct) })));
    setNextId(mix.length);
  };

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Target allocation</h2>
          <p className="text-xs text-muted mt-1">
            Crypto tickers plus <span className="font-mono">CASH</span> (cash accounts + stablecoins). Stock targets
            arrive with the Schwab connection.
          </p>
        </div>
        <button type="button" onClick={useCurrentMix} className="text-xs font-mono px-3 py-1.5 rounded-md border border-foreground/10 text-muted hover:text-foreground">
          Start from current mix
        </button>
      </div>

      <form action={action} className="mt-4 space-y-2">
        <div className="grid grid-cols-[1fr_6rem_1fr_2rem] gap-2 text-xs text-muted px-1">
          <span>Asset</span>
          <span className="text-right">Target %</span>
          <span className="text-right">Now</span>
          <span />
        </div>
        {rows.map((r) => {
          const d = byKey.get(r.key.trim().toUpperCase());
          const target = Number(r.pct) || 0;
          const off = d ? d.currentPct - target : null;
          return (
            <div key={r.id} className="grid grid-cols-[1fr_6rem_1fr_2rem] gap-2 items-center">
              <input
                name="key"
                aria-label="Asset"
                value={r.key}
                maxLength={15}
                placeholder="e.g. BTC"
                onChange={(e) => setRows(rows.map((x) => (x.id === r.id ? { ...x, key: e.target.value.toUpperCase() } : x)))}
                className={`${inputCls} uppercase`}
              />
              <input
                name="pct"
                aria-label="Target percent"
                inputMode="decimal"
                value={r.pct}
                onChange={(e) => setRows(rows.map((x) => (x.id === r.id ? { ...x, pct: e.target.value } : x)))}
                className={`${inputCls} text-right tabular-nums`}
              />
              <span className="text-right text-sm tabular-nums text-muted">
                {d ? (
                  <>
                    {d.currentPct.toFixed(1)}%{" "}
                    {off != null && Math.abs(off) >= 0.5 && (
                      <span className={off < 0 ? "text-accent" : ""}>({off > 0 ? "+" : "−"}{Math.abs(off).toFixed(1)})</span>
                    )}
                    <span className="hidden sm:inline text-xs"> · {fmtMoney(d.valueUsd * perUsd, currency)}</span>
                  </>
                ) : (
                  "—"
                )}
              </span>
              <button
                type="button"
                aria-label={`Remove ${r.key || "row"}`}
                onClick={() => setRows(rows.filter((x) => x.id !== r.id))}
                className="text-muted hover:text-loss"
              >
                ×
              </button>
            </div>
          );
        })}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <button
            type="button"
            onClick={() => {
              setRows([...rows, { id: nextId, key: rows.some((r) => r.key === CASH_KEY) ? "" : CASH_KEY, pct: "" }]);
              setNextId(nextId + 1);
            }}
            className="text-xs font-mono px-3 py-1.5 rounded-md border border-foreground/10 text-muted hover:text-foreground"
          >
            + Add row
          </button>
          <div className="flex items-center gap-3">
            <span className={`text-sm tabular-nums ${Math.abs(total - 100) <= 0.5 || rows.length === 0 ? "text-muted" : "text-loss"}`}>
              Total {total.toFixed(1)}%
            </span>
            <button disabled={pending} className="text-sm px-4 py-1.5 rounded-md bg-accent text-white hover:opacity-90 disabled:opacity-50">
              {pending ? "Saving…" : "Save targets"}
            </button>
          </div>
        </div>
        {state.message && (
          <p role="status" className={`text-sm ${state.ok ? "text-gain" : "text-loss"}`}>
            {state.message}
          </p>
        )}
      </form>
    </section>
  );
}
