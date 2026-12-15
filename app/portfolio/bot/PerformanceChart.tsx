"use client";

import { useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Performance, Period } from "@/lib/hyperliquid/stats";
import { fmtMoney, fmtMoneyCompact, fmtPct } from "@/lib/portfolio/format";

const PERIOD_LABEL: [Period, string][] = [["day", "1D"], ["week", "1W"], ["month", "1M"], ["allTime", "All"]];
const tone = (v: number | null) => (v == null ? "text-muted" : v === 0 ? "" : v > 0 ? "text-gain" : "text-loss");
const tab = (on: boolean) => `px-3 py-1 text-xs font-mono rounded-md transition-colors ${on ? "bg-accent text-white" : "text-muted hover:text-foreground"}`;

export default function PerformanceChart({ performance, currency, perUsd }: { performance: Record<Period, Performance>; currency: string; perUsd: number }) {
  const [period, setPeriod] = useState<Period>("allTime");
  const [show, setShow] = useState<"pnl" | "value">("pnl");
  const p = performance[period];
  const data = p[show].map(([t, v]) => ({ t, v: v * perUsd }));
  const good = show === "value" || p.pnlUsd >= 0;
  const color = show === "value" ? "var(--series-1)" : good ? "var(--gain)" : "var(--loss)";
  const tick = (t: number) =>
    new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", ...(period === "day" ? { hour: "numeric" } : { day: "numeric", month: "short" }) });

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <dl className="flex flex-wrap gap-x-8 gap-y-3">
          {([
            ["Profit or loss", fmtMoney(p.pnlUsd * perUsd, currency), tone(p.pnlUsd)],
            ["Return", p.returnPct == null ? "—" : fmtPct(p.returnPct, true), tone(p.returnPct)],
            ["Worst drop", p.maxDrawdownPct == null ? "—" : fmtPct(p.maxDrawdownPct, true), p.maxDrawdownPct ? "text-loss" : ""],
            ["Volume", fmtMoneyCompact(p.volumeUsd * perUsd, currency), ""],
          ] as const).map(([k, v, c]) => (
            <div key={k}>
              <dt className="text-xs text-muted">{k}</dt>
              <dd className={`mt-1 text-lg font-bold tabular-nums ${c}`}>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap gap-2">
          <div role="group" aria-label="What to show" className="flex gap-1 p-1 rounded-lg bg-surface-2/60">
            <button type="button" aria-pressed={show === "pnl"} onClick={() => setShow("pnl")} className={tab(show === "pnl")}>Profit</button>
            <button type="button" aria-pressed={show === "value"} onClick={() => setShow("value")} className={tab(show === "value")}>Balance</button>
          </div>
          <div role="group" aria-label="Period" className="flex gap-1 p-1 rounded-lg bg-surface-2/60">
            {PERIOD_LABEL.map(([k, l]) => <button key={k} type="button" aria-pressed={k === period} onClick={() => setPeriod(k)} className={tab(k === period)}>{l}</button>)}
          </div>
        </div>
      </div>
      <div className="h-64 mt-6" role="img" aria-label={`${show === "pnl" ? "Profit" : "Balance"} over time`}>
        {data.length < 2 ? (
          <p className="h-full flex items-center justify-center text-sm text-muted">The chart starts once there is some history.</p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
              <CartesianGrid stroke="var(--foreground)" strokeOpacity={0.06} vertical={false} />
              <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={tick} stroke="var(--muted)" fontSize={11} tickLine={false} axisLine={false} minTickGap={50} />
              <YAxis tickFormatter={(v: number) => fmtMoneyCompact(v, currency)} stroke="var(--muted)" fontSize={11} tickLine={false} axisLine={false} width={64} domain={["auto", "auto"]} />
              {show === "pnl" && <ReferenceLine y={0} stroke="var(--foreground)" strokeOpacity={0.25} />}
              <Tooltip
                contentStyle={{ background: "var(--surface-2)", border: "none", borderRadius: 10, fontSize: 12 }}
                labelStyle={{ color: "var(--muted)" }}
                itemStyle={{ color: "var(--foreground)" }}
                labelFormatter={(t) => new Date(Number(t)).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", dateStyle: "medium", timeStyle: "short" })}
                formatter={(v) => [fmtMoney(Number(v), currency), show === "pnl" ? "Profit" : "Balance"]}
              />
              <Area type="monotone" dataKey="v" stroke={color} strokeWidth={2} fill={color} fillOpacity={0.1} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}
