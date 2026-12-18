"use client";

import { useMemo, useState, type PointerEvent } from "react";
import { axisFor } from "./axis";
import { Choice, money, percent, signed, tone } from "./ui";

const W = 1000;
const H = 260;
const RANGES = [["30", "Month"], ["91", "Quarter"], ["365", "Year"], ["0", "All"]] as const;

export interface GapPoint {
  /** Unix milliseconds. */
  t: number;
  value: number;
  cost: number;
}

const day = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * Two lines, what the shares are worth and what they cost, with the space between them
 * green where they're worth more and red where they're worth less.
 */
export default function Gap({ all, currency }: { all: GapPoint[]; currency: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number][0]>("0");
  const [at, setAt] = useState<number | null>(null);
  const points = useMemo(() => {
    const last = all[all.length - 1]?.t ?? 0;
    return range === "0" ? all : all.filter((p) => p.t >= last - Number(range) * 864e5);
  }, [all, range]);

  if (points.length < 2) return <p className="dk-soft">The chart starts once there are two trading days to show.</p>;

  const { lo, hi, ticks } = axisFor(points.flatMap((p) => [p.value, p.cost]), currency);
  const start = points[0].t;
  const span = points[points.length - 1].t - start || 1;
  const x = (t: number) => ((t - start) / span) * W;
  const y = (v: number) => H - 10 - ((v - lo) / (hi - lo)) * (H - 20);
  const line = (key: "value" | "cost") => `M${points.map((p) => `${x(p.t).toFixed(1)} ${y(p[key]).toFixed(1)}`).join("L")}`;

  // The space between the lines, one piece per day, cut where they cross.
  const fill = { up: "", down: "" };
  const piece = (to: "up" | "down", corners: [number, number][]) => {
    fill[to] += `M${corners.map(([a, b]) => `${a.toFixed(1)} ${b.toFixed(1)}`).join("L")}Z`;
  };
  for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1], points[i]];
    const [d0, d1] = [p.value - p.cost, q.value - q.cost];
    if (d0 * d1 >= 0) {
      piece(d0 + d1 >= 0 ? "up" : "down", [[x(p.t), y(p.value)], [x(q.t), y(q.value)], [x(q.t), y(q.cost)], [x(p.t), y(p.cost)]]);
      continue;
    }
    const f = d0 / (d0 - d1);
    const meet: [number, number] = [x(p.t + f * (q.t - p.t)), y(p.cost + f * (q.cost - p.cost))];
    piece(d0 > 0 ? "up" : "down", [[x(p.t), y(p.value)], meet, [x(p.t), y(p.cost)]]);
    piece(d1 > 0 ? "up" : "down", [meet, [x(q.t), y(q.value)], [x(q.t), y(q.cost)]]);
  }

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = start + ((e.clientX - box.left) / box.width) * span;
    setAt(points.reduce((best, p, i) => (Math.abs(p.t - t) < Math.abs(points[best].t - t) ? i : best), 0));
  };
  const shown = points[at ?? points.length - 1];
  const gain = shown.value - shown.cost;
  const last = at == null || at === points.length - 1;

  return (
    <section aria-label="Market value against cost" className="dk-stack">
      <div className="dk-between">
        <p className="dk-gapnow">
          <span className="dk-soft">{last ? "Now" : day.format(shown.t)}</span>{" "}
          <span className="dk-legend">Market value {money(shown.value, currency)}</span>{" "}
          <span className="dk-legend dk-legend-cost">Cost {money(shown.cost, currency)}</span>{" "}
          <span className={tone(gain)}>{signed(gain, currency)} <small>{shown.cost > 0 && percent((gain / shown.cost) * 100)}</small></span>
        </p>
        <Choice label="Period" value={range} options={RANGES} onPick={(v) => { setRange(v); setAt(null); }} />
      </div>
      <div className="dk-chartbox">
        <div className="dk-amounts" aria-hidden style={{ width: `${Math.max(...ticks.map((k) => k.text.length))}ch` }}>
          {ticks.map((k) => <span key={k.v} style={{ top: `${(y(k.v) / H) * 100}%` }}>{k.text}</span>)}
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="dk-line dk-gap" role="img"
          aria-label={`Market value ${money(points[points.length - 1].value, currency)} against cost ${money(points[points.length - 1].cost, currency)}`}
          onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}>
          {ticks.map((k) => <line key={k.v} x1={0} x2={W} y1={y(k.v)} y2={y(k.v)} className="dk-grid" />)}
          <path d={fill.up} className="dk-gap-up" />
          <path d={fill.down} className="dk-gap-down" />
          <path d={line("cost")} className="dk-gap-cost" />
          <path d={line("value")} className="dk-path" />
          {at != null && <line x1={x(points[at].t)} x2={x(points[at].t)} y1={0} y2={H} className="dk-cursor" />}
        </svg>
        <div className="dk-under dk-ends dk-soft"><span>{day.format(points[0].t)}</span><span>Now</span></div>
      </div>
    </section>
  );
}
