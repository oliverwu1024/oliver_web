"use client";

import Link from "next/link";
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
import { RANGES, type Range, type SeriesPoint } from "@/lib/portfolio/types";
import Delta from "./Delta";

const RANGE_LABEL: Record<Range, string> = { "1d": "1D", "1w": "1W", "1m": "1M", "3m": "3M", "1y": "1Y" };

function fmtTick(t: number, range: Range) {
  const d = new Date(t);
  if (range === "1d") return d.toLocaleTimeString(undefined, { hour: "numeric" });
  if (range === "1y") return d.toLocaleDateString(undefined, { month: "short" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export default function ValueChart({
  history,
  range,
  basePath,
  currency,
}: {
  history: SeriesPoint[];
  range: Range;
  basePath: string;
  currency: string;
}) {
  const first = history[0]?.v;
  const last = history[history.length - 1]?.v;
  const change = first != null && last != null ? last - first : null;
  const changePct = change != null && first ? (change / Math.abs(first)) * 100 : null;

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Value over time</h2>
          <div className="mt-1 text-sm">
            <Delta abs={change} pct={changePct} currency={currency} />
            <span className="text-muted"> in {RANGE_LABEL[range]}</span>
          </div>
        </div>
        <nav aria-label="Time range" className="flex gap-1 p-1 rounded-lg bg-surface-2/60">
          {RANGES.map((r) => (
            <Link
              key={r}
              href={`${basePath}?range=${r}`}
              scroll={false}
              aria-current={r === range ? "page" : undefined}
              className={`px-3 py-1 text-xs font-mono rounded-md transition-colors ${
                r === range ? "bg-accent text-white" : "text-muted hover:text-foreground"
              }`}
            >
              {RANGE_LABEL[r]}
            </Link>
          ))}
        </nav>
      </div>

      {history.length < 2 ? (
        <p className="h-64 flex items-center justify-center text-sm text-muted">
          No history available for this range yet.
        </p>
      ) : (
        <div className="h-64 sm:h-80">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={history} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="pf-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.25} />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--foreground)" strokeOpacity={0.06} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(t: number) => fmtTick(t, range)}
                tick={{ fill: "var(--muted)", fontSize: 11 }}
                tickLine={false}
                axisLine={{ stroke: "var(--foreground)", strokeOpacity: 0.12 }}
                minTickGap={40}
              />
              <YAxis
                dataKey="v"
                domain={["auto", "auto"]}
                tickFormatter={(v: number) => fmtMoneyCompact(v, currency)}
                tick={{ fill: "var(--muted)", fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={56}
              />
              <Tooltip
                cursor={{ stroke: "var(--muted)", strokeWidth: 1, strokeDasharray: "3 3" }}
                content={({ active, payload }) => {
                  const p = payload?.[0]?.payload as SeriesPoint | undefined;
                  if (!active || !p) return null;
                  return (
                    <div className="px-3 py-2 rounded-lg bg-surface-2 border border-foreground/10 text-xs shadow-lg">
                      <div className="text-muted">
                        {new Date(p.t).toLocaleString(undefined, {
                          day: "numeric",
                          month: "short",
                          year: range === "1y" ? "numeric" : undefined,
                          hour: range === "1d" || range === "1w" ? "numeric" : undefined,
                          minute: range === "1d" ? "2-digit" : undefined,
                        })}
                      </div>
                      <div className="font-semibold tabular-nums">{fmtMoney(p.v, currency)}</div>
                    </div>
                  );
                }}
              />
              <Area
                type="monotone"
                dataKey="v"
                stroke="var(--accent)"
                strokeWidth={2}
                fill="url(#pf-fill)"
                activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
