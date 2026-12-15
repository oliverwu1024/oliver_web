"use client";

import { useState, type PointerEvent } from "react";

const W = 1000;
const H = 320;

export interface LinePoint {
  t: number;
  v: number;
}

/** One line over time. Points at the moment under the pointer, or null when it leaves. */
export default function Line({ points, label, base, onPoint }: { points: LinePoint[]; label: string; /** Where the quiet horizontal line goes. */ base: number; onPoint: (i: number | null) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const values = points.map((p) => p.v).concat(base);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const start = points[0].t;
  const span = points[points.length - 1].t - start || 1;
  const x = (t: number) => ((t - start) / span) * W;
  const y = (v: number) => (hi === lo ? H / 2 : H - 10 - ((v - lo) / (hi - lo)) * (H - 20));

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
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="dk-line" role="img" aria-label={label} onPointerMove={move} onPointerDown={move} onPointerLeave={() => point(null)}>
      <line x1={0} x2={W} y1={y(base)} y2={y(base)} className="dk-base" />
      <path d={`M${points.map((p) => `${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join("L")}`} className="dk-path" />
      {here && <line x1={x(here.t)} x2={x(here.t)} y1={0} y2={H} className="dk-cursor" />}
    </svg>
  );
}
