import { fmtPct, fmtMoney } from "@/lib/portfolio/format";

export interface ClassSlice {
  key: string;
  label: string;
  value: number | null; // null = not connected
  color: string; // CSS var of a validated categorical slot
}

/** Stocks / crypto / cash as one 100% bar, plus a labelled legend with values. */
export default function ClassAllocation({ slices, currency }: { slices: ClassSlice[]; currency: string }) {
  const live = slices.filter((s) => s.value != null && s.value > 0);
  const total = live.reduce((a, s) => a + (s.value ?? 0), 0);

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <h2 className="text-sm font-mono text-muted uppercase tracking-wider mb-5">Allocation by asset class</h2>

      {total > 0 ? (
        <div className="flex h-4 gap-[2px] rounded-full overflow-hidden" role="img" aria-label={
          live.map((s) => `${s.label} ${fmtPct(((s.value ?? 0) / total) * 100)}`).join(", ")
        }>
          {live.map((s) => {
            const pct = ((s.value ?? 0) / total) * 100;
            return (
              <div
                key={s.key}
                title={`${s.label}: ${fmtMoney(s.value ?? 0, currency)} (${fmtPct(pct)})`}
                className="h-full first:rounded-l-full last:rounded-r-full transition-opacity hover:opacity-80"
                style={{ width: `${pct}%`, background: s.color, minWidth: 4 }}
              />
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-muted">Nothing to show yet.</p>
      )}

      <ul className="grid sm:grid-cols-3 gap-4 mt-6">
        {slices.map((s) => {
          const pct = s.value != null && total > 0 ? (s.value / total) * 100 : null;
          return (
            <li key={s.key} className="flex items-start gap-3">
              <span aria-hidden className="mt-1.5 w-3 h-3 rounded-sm shrink-0" style={{ background: s.color }} />
              <div>
                <div className="text-sm text-muted">{s.label}</div>
                {s.value == null ? (
                  <div className="text-lg font-semibold text-muted">Not connected</div>
                ) : (
                  <div className="text-lg font-semibold tabular-nums">
                    {pct != null ? fmtPct(pct) : "—"}
                    <span className="text-sm font-normal text-muted ml-2">{fmtMoney(s.value, currency)}</span>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
