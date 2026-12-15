"use client";

import { useMemo, useState, type PointerEvent } from "react";
import type { DeskOverview } from "@/lib/desk/types";
import { ago, Choice, day, money, percent, signed, tone } from "./ui";

const RANGES = [["7", "Week"], ["30", "Month"], ["91", "Quarter"], ["365", "Year"], ["0", "All"]] as const;
const W = 1000;
const H = 320;

/** Net worth, its daily history, and any past day under the pointer. */
export default function NetWorth({ o, sentence }: { o: DeskOverview; sentence: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number][0]>("91");
  const [at, setAt] = useState<number | null>(null);

  const points = useMemo(() => {
    const now = { t: o.updatedAt, total: o.net, partial: false };
    const first = range === "0" ? 0 : o.updatedAt - Number(range) * 864e5;
    // Days with a missing source would look like a crash, so they're left out.
    return [...o.history.filter((p) => !p.partial && p.t >= first && p.t < o.updatedAt), now];
  }, [o, range]);

  const lo = Math.min(...points.map((p) => p.total));
  const hi = Math.max(...points.map((p) => p.total));
  const start = points[0].t;
  const span = points[points.length - 1].t - start || 1;
  const x = (t: number) => ((t - start) / span) * W;
  const y = (v: number) => (hi === lo ? H / 2 : H - 10 - ((v - lo) / (hi - lo)) * (H - 20));

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = start + ((e.clientX - box.left) / box.width) * span;
    setAt(points.reduce((best, p, i) => (Math.abs(p.t - t) < Math.abs(points[best].t - t) ? i : best), 0));
  };
  const past = at != null && at < points.length - 1 ? points[at] : null;
  const change = points[points.length - 1].total - points[0].total;

  return (
    <>
      <div>
        <h1 className="dk-label">{past ? `Net worth on ${day(past.t)}` : "Net worth"}</h1>
        <div className="dk-figure">{money(past ? past.total : o.net, o.currency)}</div>
        <p className="dk-lead">{sentence}</p>
        {o.since && (
          <p className="dk-soft">
            <span className={tone(o.since.change)}>{signed(o.since.change, o.currency)}</span> {percent(o.since.pct) && `(${percent(o.since.pct)}) `}
            since {o.since.label}, counting money you added or spent{o.since.partial && ". That day's record was incomplete"}.
          </p>
        )}
        <p className="dk-soft dk-small" suppressHydrationWarning>Updated {ago(o.updatedAt)}</p>
      </div>
      <section aria-label="Net worth history">
        <Choice label="Period" value={range} options={RANGES} onPick={(v) => { setRange(v); setAt(null); }} />
        {points.length < 2 ? (
          <p className="dk-soft">The line appears after a second day is saved. One is saved every day.</p>
        ) : (
          <>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="dk-line" role="img" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}
              aria-label={`Net worth went from ${money(points[0].total, o.currency)} to ${money(o.net, o.currency)}`}>
              <line x1={0} x2={W} y1={y(points[0].total)} y2={y(points[0].total)} className="dk-base" />
              <path d={`M${points.map((p) => `${x(p.t).toFixed(1)} ${y(p.total).toFixed(1)}`).join("L")}`} className="dk-path" />
              {past && <line x1={x(past.t)} x2={x(past.t)} y1={0} y2={H} className="dk-cursor" />}
            </svg>
            <div className="dk-ends dk-soft"><span>{day(points[0].t)}</span><span className={tone(change)}>{signed(change, o.currency)}</span><span>Now</span></div>
          </>
        )}
      </section>
    </>
  );
}
