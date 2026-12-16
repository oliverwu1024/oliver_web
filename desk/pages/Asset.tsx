"use client";

import { useMemo, useState, type ComponentProps } from "react";
import PriceChart, { type ChartLine, type ChartMarker } from "@/app/portfolio/_components/PriceChart";
import type { DeskAsset } from "@/lib/desk/types";
import { CHART_RANGE_LABEL, CHART_RANGES, INTERVAL_LABEL, INTERVALS, isInterval, RANGE_INTERVAL, type ChartRange, type Interval, type Market } from "@/lib/market/types";
import { fmtPct, fmtPrice } from "@/lib/portfolio/format";
import { href, refresh, send } from "../store";
import { plainPrice } from "../order";
import { Choice, Go, percent, tone } from "../ui";

const RANGE_OPTIONS = CHART_RANGES.map((r) => [r, CHART_RANGE_LABEL[r]] as const);
const BAR_OPTIONS = INTERVALS.map((i) => [i, INTERVAL_LABEL[i]] as const);

export function priceSentence(a: DeskAsset, today: number | null | undefined): string {
  const first = a.dip?.levels[0];
  const moved = today == null ? "" : `${today < 0 ? "Down" : "Up"} ${Math.abs(today).toFixed(1)}% today. `;
  return first ? `${moved}Its first buying level is ${fmtPrice(first.priceUsd)}, ${Math.abs(first.awayPct).toFixed(1)}% below the current price.` : `${moved}There's no clear buying level below the price right now.`;
}

/** How far back the chart goes, and how long each bar is. Picking a period goes back to its usual bars. */
export function ChartControls({ range, bars, changePct, onPick }: { range: ChartRange; bars: Interval; changePct?: number | null; onPick: (range: ChartRange, bars?: Interval) => void }) {
  return (
    <div className="dk-controls">
      <Choice label="Period" value={range} options={RANGE_OPTIONS} onPick={(r) => onPick(r)} />
      <label className="dk-soft">Bars <select value={bars} onChange={(e) => isInterval(e.target.value) && onPick(range, e.target.value)}>{BAR_OPTIONS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
      {changePct != null && <span className={tone(changePct)}>{percent(changePct)}</span>}
    </div>
  );
}

/** The address of an asset's data for what the controls say. */
export const assetKey = (market: Market, symbol: string, range: ChartRange, bars: Interval) =>
  `asset?${new URLSearchParams({ market, symbol, range, ...(bars !== RANGE_INTERVAL[range] ? { bars } : {}) })}`;

/** Buying levels, what the owner paid on average, and when they bought. */
export function Chart({ a, avgUsd, pick }: { a: DeskAsset; avgUsd: number | null; pick?: ComponentProps<typeof PriceChart>["pick"] }) {
  const lines = useMemo<ChartLine[]>(() => [
    ...(a.dip?.levels ?? []).map((l) => ({ price: l.priceUsd, label: "Buy", color: "level" as const })),
    ...(avgUsd ? [{ price: avgUsd, label: "Your average", color: "accent" as const, dashed: false }] : []),
  ], [a, avgUsd]);
  const markers = useMemo<ChartMarker[]>(() => (a.journal?.buys ?? []).map((t) => ({ t, label: "Bought" })), [a]);
  return <PriceChart desk candles={a.candles} interval={a.interval} visibleFrom={a.from} lines={lines} markers={markers} pick={pick} />;
}

function Watch({ a }: { a: DeskAsset }) {
  const [note, setNote] = useState("");
  return (
    <>
      <button type="button" className="dk-option" onClick={async () => {
        const r = await send(a.watched ? "act/unwatch" : "act/watch", { market: a.market, symbol: a.symbol });
        setNote(r.message ?? "");
        if (r.ok) refresh(`asset?market=${a.market}&symbol=${a.symbol}`, "ideas", "stocks", "radar");
      }}>{a.watched ? "Stop watching" : "Watch it"}</button>
      {note && <p role="status" className="dk-soft">{note}</p>}
    </>
  );
}

export function Moment({ a }: { a: DeskAsset }) {
  const d = a.dip;
  return (
    <section>
      <h2>Is it a good moment?</h2>
      {!d ? <p className="dk-soft">There isn&apos;t enough price history to score this.</p> : (
        <>
          <div className="dk-moment"><span className="dk-score">{d.score}</span><b>{d.zone}</b></div>
          <div className="dk-meter" role="meter" aria-label="Dip score" aria-valuemin={0} aria-valuemax={100} aria-valuenow={d.score}><div style={{ width: `${d.score}%` }} /></div>
          {d.notes.map((n) => <p key={n} className="dk-warn">{n}</p>)}
          <dl className="dk-facts">
            <div><dt>RSI, day and week</dt><dd>{d.rsiDaily?.toFixed(0) ?? "None"} / {d.rsiWeekly?.toFixed(0) ?? "None"}</dd></div>
            <div><dt>Against 200-day average</dt><dd className={tone(d.vs200Pct)}>{d.vs200Pct == null ? "Too new" : fmtPct(d.vs200Pct, true)}</dd></div>
            <div><dt>From 1-year high</dt><dd>{d.fromHighPct == null ? "Too new" : fmtPct(d.fromHighPct, true)}</dd></div>
            <div><dt>Against 50-day average</dt><dd className={tone(a.more.vs50Pct)}>{a.more.vs50Pct == null ? "Too new" : fmtPct(a.more.vs50Pct, true)}</dd></div>
            <div><dt>Usual daily move</dt><dd>{a.more.dailyMovePct == null ? "Too new" : `${a.more.dailyMovePct.toFixed(1)}%`}</dd></div>
            <div><dt>Nearest support</dt><dd>{a.more.support == null ? "None" : fmtPrice(a.more.support)}</dd></div>
            <div><dt>Nearest resistance</dt><dd>{a.more.resistance == null ? "None" : fmtPrice(a.more.resistance)}</dd></div>
          </dl>
          {d.levels.length > 0 && <h3>Where to buy</h3>}
          {d.levels.map((l) => (
            <div key={l.priceUsd} className="dk-level"><span>{fmtPrice(l.priceUsd)}</span><span className="dk-soft">{fmtPct(l.awayPct, true)}</span><small className="dk-soft">{l.why}</small></div>
          ))}
        </>
      )}
    </section>
  );
}

/** Things to do with an asset, besides buying it here. */
export function Actions({ a }: { a: DeskAsset }) {
  const first = a.dip?.levels[0];
  return (
    <div className="dk-choice">
      <Watch a={a} />
      <Go className="dk-option" to={href({ page: "alerts", market: a.market, symbol: a.symbol, price: first && plainPrice(first.priceUsd) })}>{first ? `Alert me at ${fmtPrice(first.priceUsd)}` : "Set a price alert"}</Go>
      <Go className="dk-option" to={href({ page: "journal", market: a.market, symbol: a.symbol })}>Log a buy</Go>
    </div>
  );
}
