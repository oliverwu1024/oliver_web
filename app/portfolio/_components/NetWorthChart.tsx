"use client";

import { useMemo, useState, useTransition } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fmtMoney, fmtMoneyCompact } from "@/lib/portfolio/format";
import { snapshotNow, type RefreshState } from "../actions";
import Delta from "./Delta";

export interface NetWorthPoint {
  t: number;
  date: string;
  crypto: number;
  stocks: number;
  cash: number;
  total: number;
  partial: boolean;
}

const RANGES = [
  { key: "1m", label: "1M", days: 30 },
  { key: "3m", label: "3M", days: 90 },
  { key: "1y", label: "1Y", days: 365 },
  { key: "all", label: "All", days: Infinity },
] as const;

const SERIES = [
  { key: "crypto", label: "Crypto", color: "var(--series-1)" },
  { key: "stocks", label: "Stocks", color: "var(--series-2)" },
  { key: "cash", label: "Cash", color: "var(--series-3)" },
] as const;

function SnapshotButton() {
  const [pending, start] = useTransition();
  const [state, setState] = useState<RefreshState | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button
        onClick={() => start(async () => setState(await snapshotNow()))}
        disabled={pending}
        className="text-xs font-mono px-3 py-1 rounded-md border border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30 disabled:opacity-60"
      >
        {pending ? "Saving…" : "Save snapshot now"}
      </button>
      {state && !pending && (
        <span role="status" className={`text-xs font-mono ${state.ok ? "text-gain" : "text-muted"}`}>
          {state.ok ? "✓ " : ""}
          {state.message}
        </span>
      )}
    </span>
  );
}

export default function NetWorthChart({
  points,
  currency,
}: {
  points: NetWorthPoint[];
  currency: string;
}) {
  const [range, setRange] = useState<(typeof RANGES)[number]["key"]>("all");

  const data = useMemo(() => {
    const days = RANGES.find((r) => r.key === range)!.days;
    if (!Number.isFinite(days)) return points;
    // Measure back from the latest snapshot (keeps render pure).
    const latest = points[points.length - 1]?.t ?? 0;
    const from = latest - days * 864e5;
    return points.filter((p) => p.t >= from);
  }, [points, range]);

  const hasStocks = points.some((p) => p.stocks !== 0);
  const series = SERIES.filter((s) => s.key !== "stocks" || hasStocks);
  const first = data[0]?.total;
  const last = data[data.length - 1]?.total;
  const change = first != null && last != null ? last - first : null;
  const changePct = change != null && first ? (change / Math.abs(first)) * 100 : null;

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
        <div>
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Net worth history</h2>
          <div className="mt-1 text-sm">
            {data.length >= 2 ? (
              <>
                <Delta abs={change} pct={changePct} currency={currency} />
                <span className="text-muted"> over {data.length} days</span>
              </>
            ) : (
              <span className="text-muted">
                {points.length} snapshot{points.length === 1 ? "" : "s"} so far · one is saved daily
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <SnapshotButton />
          <div role="tablist" className="flex gap-1 p-1 rounded-lg bg-surface-2/60">
            {RANGES.map((r) => (
              <button
                key={r.key}
                role="tab"
                aria-selected={r.key === range}
                onClick={() => setRange(r.key)}
                className={`px-3 py-1 text-xs font-mono rounded-md transition-colors ${
                  r.key === range ? "bg-accent text-white" : "text-muted hover:text-foreground"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Legend: colour + name, so identity never relies on colour alone */}
      <ul className="flex flex-wrap gap-4 mb-3 text-xs text-muted">
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden className="w-3 h-3 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </li>
        ))}
      </ul>

      {data.length < 2 ? (
        <p className="h-56 flex items-center justify-center text-center text-sm text-muted px-6">
          The chart appears once there are at least two daily snapshots. A new one is saved automatically
          every morning — or save today&apos;s now.
        </p>
      ) : (
        <div className="h-64 sm:h-80">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--foreground)" strokeOpacity={0.06} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(t: number) =>
                  new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" })
                }
                tick={{ fill: "var(--muted)", fontSize: 11 }}
                tickLine={false}
                axisLine={{ stroke: "var(--foreground)", strokeOpacity: 0.12 }}
                minTickGap={40}
              />
              <YAxis
                tickFormatter={(v: number) => fmtMoneyCompact(v, currency)}
                tick={{ fill: "var(--muted)", fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={64}
              />
              <Tooltip
                cursor={{ stroke: "var(--muted)", strokeWidth: 1, strokeDasharray: "3 3" }}
                content={({ active, payload }) => {
                  const p = payload?.[0]?.payload as NetWorthPoint | undefined;
                  if (!active || !p) return null;
                  return (
                    <div className="px-3 py-2 rounded-lg bg-surface-2 border border-foreground/10 text-xs shadow-lg space-y-0.5">
                      <div className="text-muted">
                        {p.date}
                        {p.partial && " · incomplete"}
                      </div>
                      <div className="font-semibold tabular-nums">{fmtMoney(p.total, currency)}</div>
                      {series.map((s) => (
                        <div key={s.key} className="flex items-center gap-1.5 tabular-nums">
                          <span aria-hidden className="w-2 h-2 rounded-sm" style={{ background: s.color }} />
                          <span className="text-muted">{s.label}</span>
                          <span className="ml-auto pl-3">{fmtMoney(p[s.key], currency)}</span>
                        </div>
                      ))}
                    </div>
                  );
                }}
              />
              {series.map((s) => (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  stackId="nw"
                  stroke="var(--surface)"
                  strokeWidth={2}
                  fill={s.color}
                  fillOpacity={0.85}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
