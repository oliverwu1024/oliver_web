import Link from "next/link";
import { fmtPct, fmtPrice } from "@/lib/portfolio/format";
import { FLAG_TEXT, LABEL_TEXT, type RadarLabel } from "@/lib/analysis/radar";
import type { RadarRow } from "@/lib/analysis/load";
import TokenIcon from "../_components/TokenIcon";

const LABEL_STYLE: Record<RadarLabel, { bar: string; chip: string }> = {
  strong: { bar: "bg-gain", chip: "bg-gain/15 text-gain border-gain/30" },
  accumulate: { bar: "bg-accent", chip: "bg-accent/15 text-accent border-accent/30" },
  neutral: { bar: "bg-muted", chip: "bg-foreground/5 text-muted border-foreground/10" },
  wait: { bar: "bg-[var(--series-2)]", chip: "bg-[var(--series-2)]/15 text-[var(--series-2)] border-[var(--series-2)]/30" },
};

const pct = (v: number | null) => (v == null ? "—" : fmtPct(v, true));

export default function RadarTable({ rows, errors }: { rows: RadarRow[]; errors: { key: string; message: string }[] }) {
  return (
    <section className="rounded-2xl bg-surface border border-foreground/5 overflow-hidden">
      <div className="px-6 pt-5 pb-3">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Buy radar</h2>
        <p className="text-xs text-muted mt-1">
          Dip score 0–100 from daily &amp; weekly RSI, distance below the 50/200-day averages, Bollinger position, drop
          from the 1-year high and the last week&apos;s move. Higher = more stretched to the downside.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="px-6 pb-6 text-sm text-muted">Nothing to score yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted">
              <tr className="border-y border-foreground/5">
                <th scope="col" className="px-6 py-2 text-left font-medium">Asset</th>
                <th scope="col" className="px-3 py-2 text-left font-medium w-48">Dip score</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">RSI d / w</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">vs 200d</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">From 1y high</th>
                <th scope="col" className="px-6 py-2 text-left font-medium">Buy levels</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/5">
              {rows.map((r) => {
                const style = LABEL_STYLE[r.label];
                return (
                  <tr key={`${r.market}:${r.key}`} className="align-top hover:bg-surface-2/30">
                    <td className="px-6 py-3">
                      <Link href={`/portfolio/markets/${r.market}/${encodeURIComponent(r.key)}`} className="flex items-center gap-3 group">
                        <TokenIcon src={r.iconUrl} symbol={r.key} />
                        <div>
                          <div className="font-semibold group-hover:text-accent">{r.key}</div>
                          <div className="text-xs text-muted tabular-nums">
                            {fmtPrice(r.price)}
                            {!r.held && <span className="ml-1.5 px-1.5 rounded bg-foreground/5">{r.watched ? "watching" : "target"}</span>}
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2">
                        <span className="w-8 text-right font-semibold tabular-nums">{r.score}</span>
                        <div className="flex-1 h-1.5 rounded-full bg-foreground/10 overflow-hidden" aria-hidden>
                          <div className={`h-full ${style.bar}`} style={{ width: `${r.score}%` }} />
                        </div>
                      </div>
                      <span className={`inline-block mt-1.5 text-[11px] px-2 py-0.5 rounded-full border ${style.chip}`}>
                        {LABEL_TEXT[r.label]}
                      </span>
                      {r.market === "stock" && (
                        <Link href={`/portfolio/stocks/buy?symbol=${encodeURIComponent(r.key)}`} className="ml-2 text-xs text-accent hover:underline">
                          Buy
                        </Link>
                      )}
                      {r.flags.map((f) => (
                        <div key={f} className="text-[11px] text-muted mt-1">⚠ {FLAG_TEXT[f]}</div>
                      ))}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {r.rsiDaily?.toFixed(0) ?? "—"} / {r.rsiWeekly?.toFixed(0) ?? "—"}
                    </td>
                    <td className={`px-3 py-3 text-right tabular-nums ${(r.vsSma200Pct ?? 0) < 0 ? "text-loss" : "text-gain"}`}>
                      {pct(r.vsSma200Pct)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-muted">{pct(r.drawdown1yPct)}</td>
                    <td className="px-6 py-3">
                      {r.levels.length === 0 ? (
                        <span className="text-muted">—</span>
                      ) : (
                        <ul className="space-y-1">
                          {r.levels.map((l) => (
                            <li key={l.price} className="tabular-nums">
                              <span className="font-medium">{fmtPrice(l.price)}</span>{" "}
                              <span className="text-xs text-muted">
                                ({fmtPct(l.distancePct, true)}) · {l.sources.join(" + ")}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {errors.length > 0 && (
        <p className="px-6 py-3 text-xs text-muted border-t border-foreground/5">
          Not scored: {errors.map((e) => `${e.key} (${e.message})`).join(", ")}
        </p>
      )}
    </section>
  );
}
