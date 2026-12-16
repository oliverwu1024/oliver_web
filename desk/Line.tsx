"use client";

import { useState, type PointerEvent, type ReactNode } from "react";
import { axisFor } from "./axis";

const W = 1000;
const H = 320;

export interface LinePoint {
  t: number;
  v: number;
}

/** One line over time, with amounts beside it and anything else (like dates) under it. Points at the moment under the pointer, or null when it leaves. */
export default function Line({ points, label, base, currency, onPoint, children }: { points: LinePoint[]; label: string; /** Where the quiet horizontal line goes. */ base: number; /** What the points are in. */ currency: string; onPoint: (i: number | null) => void; children?: ReactNode }) {
  const [at, setAt] = useState<number | null>(null);
  const { lo, hi, ticks } = axisFor(points.map((p) => p.v).concat(base), currency);
  const start = points[0].t;
  const span = points[points.length - 1].t - start || 1;
  const x = (t: number) => ((t - start) / span) * W;
  const y = (v: number) => H - 10 - ((v - lo) / (hi - lo)) * (H - 20);

  const point = (i: number | null) => {
    setAt(i);
    onPoint(i);
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = start + ((e.clientX - box.left) / box.width) * span;
    point(points.reduce((best, p, i) => (Math.abs(p.t - t) < Math.abs(points[best].t - t) ? i : best), 0));
  };
  const here = at == null ? undefined : points[at];

  return (
    <div className="dk-chartbox">
      {/* Outside the drawing, which is stretched to fit and would stretch the text too. */}
      <div className="dk-amounts" aria-hidden style={{ width: `${Math.max(...ticks.map((k) => k.text.length))}ch` }}>
        {ticks.map((k) => <span key={k.v} style={{ top: `${(y(k.v) / H) * 100}%` }}>{k.text}</span>)}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="dk-line" role="img" aria-label={label} onPointerMove={move} onPointerDown={move} onPointerLeave={() => point(null)}>
        {ticks.map((k) => <line key={k.v} x1={0} x2={W} y1={y(k.v)} y2={y(k.v)} className="dk-grid" />)}
        <line x1={0} x2={W} y1={y(base)} y2={y(base)} className="dk-base" />
        <path d={`M${points.map((p) => `${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join("L")}`} className="dk-path" />
        {here && <line x1={x(here.t)} x2={x(here.t)} y1={0} y2={H} className="dk-cursor" />}
      </svg>
      {children && <div className="dk-under">{children}</div>}
    </div>
  );
}
