"use client";

import { useMemo, useState } from "react";
import { chainName, fmtPct, fmtMoney, KIND_LABEL } from "@/lib/portfolio/format";
import type { Holding } from "@/lib/portfolio/types";

const VIEWS = {
  asset: { label: "Asset", key: (h: Holding) => h.symbol },
  chain: { label: "Chain", key: (h: Holding) => chainName(h.chain) },
  wallet: { label: "Wallet", key: (h: Holding) => h.walletLabel },
  type: { label: "Type", key: (h: Holding) => KIND_LABEL[h.kind] ?? h.kind },
} as const;
type View = keyof typeof VIEWS;

const MAX_ROWS = 8;

/** Share of gross assets (debt excluded), as a bar list — one hue, ranked. */
export default function AllocationCard({ holdings, currency }: { holdings: Holding[]; currency: string }) {
  const [view, setView] = useState<View>("asset");

  const { rows, gross } = useMemo(() => {
    const totals = new Map<string, number>();
    let gross = 0;
    for (const h of holdings) {
      if (h.value <= 0) continue;
      gross += h.value;
      const k = VIEWS[view].key(h);
      totals.set(k, (totals.get(k) ?? 0) + h.value);
    }
    const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    const rows = sorted.slice(0, MAX_ROWS);
    if (sorted.length > MAX_ROWS) {
      rows.push(["Other", sorted.slice(MAX_ROWS).reduce((a, [, v]) => a + v, 0)]);
    }
    return { rows, gross };
  }, [holdings, view]);

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Allocation</h2>
        <div role="tablist" className="flex gap-1 p-1 rounded-lg bg-surface-2/60">
          {(Object.keys(VIEWS) as View[]).map((v) => (
            <button
              key={v}
              role="tab"
              aria-selected={v === view}
              onClick={() => setView(v)}
              className={`px-3 py-1 text-xs font-mono rounded-md transition-colors ${
                v === view ? "bg-accent text-white" : "text-muted hover:text-foreground"
              }`}
            >
              {VIEWS[v].label}
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted">No assets.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map(([name, value]) => {
            const pct = gross > 0 ? (value / gross) * 100 : 0;
            return (
              <li key={name} title={`${name}: ${fmtMoney(value, currency)} (${fmtPct(pct)})`}>
                <div className="flex items-baseline justify-between gap-3 text-sm mb-1">
                  <span className="truncate">{name}</span>
                  <span className="tabular-nums text-muted shrink-0">
                    {fmtMoney(value, currency)} <span className="text-foreground font-medium ml-2">{fmtPct(pct)}</span>
                  </span>
                </div>
                <div className="h-2 rounded-full bg-surface-2/70 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-accent"
                    style={{ width: `${Math.max(pct, 0.5)}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
