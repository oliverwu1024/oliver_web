"use client";

import { useMemo, useState } from "react";
import type { DeskOverview } from "@/lib/desk/types";
import Line from "./Line";
import { ago, Choice, money, percent, recordedDay, signed, tone } from "./ui";

const RANGES = [["7", "Week"], ["30", "Month"], ["91", "Quarter"], ["365", "Year"], ["0", "All"]] as const;

/** Net worth, its daily history, and any past day under the pointer. */
export default function NetWorth({ o, sentence }: { o: DeskOverview; sentence: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number][0]>("91");
  const [at, setAt] = useState<number | null>(null);

  const points = useMemo(() => {
    const now = { t: o.updatedAt, v: o.net, split: null };
    const first = range === "0" ? 0 : o.updatedAt - Number(range) * 864e5;
    // Days with a missing source would look like a crash, so they're left out.
    return [...o.history.filter((p) => !p.partial && p.t >= first && p.t < o.updatedAt).map((p) => ({ t: p.t, v: p.total, split: p })), now];
  }, [o, range]);

  const past = at != null && at < points.length - 1 ? points[at] : null;
  const change = o.net - points[0].v;

  return (
    <>
      <div>
        <h1 className="dk-label">{past ? `Net worth on ${recordedDay(past.t)}` : "Net worth"}</h1>
        <div className="dk-figure">{money(past ? past.v : o.net, o.currency)}</div>
        <p className="dk-lead">{past?.split ? `Crypto ${money(past.split.crypto, o.currency)}, stocks ${money(past.split.stocks, o.currency)} and cash ${money(past.split.cash, o.currency)}.` : sentence}</p>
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
          <Line points={points} base={points[0].v} currency={o.currency} onPoint={setAt} label={`Net worth went from ${money(points[0].v, o.currency)} to ${money(o.net, o.currency)}`}>
            <div className="dk-ends dk-soft"><span>{recordedDay(points[0].t)}</span><span className={tone(change)}>{signed(change, o.currency)}</span><span>Now</span></div>
          </Line>
        )}
      </section>
    </>
  );
}
