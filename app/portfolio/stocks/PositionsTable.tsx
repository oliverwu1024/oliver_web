"use client";

import Link from "next/link";
import { useState } from "react";
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";

/** Amounts in USD. null = Schwab didn't say. */
export interface PositionRow {
  symbol: string;
  name: string;
  chartable: boolean;
  etf: boolean;
  qty: number;
  price: number | null;
  lastUsd: number | null;
  lastAt: number | null;
  regularUsd: number | null;
  priceChange: number | null;
  priceChangePct: number | null;
  value: number;
  dayChange: number | null;
  dayChangePct: number | null;
  cost: number | null;
  gain: number | null;
  gainPct: number | null;
}

type Key = "symbol" | "qty" | "price" | "priceChange" | "priceChangePct" | "value" | "dayChange" | "dayChangePct" | "cost" | "gain" | "gainPct";
const COLUMNS: [Key, string][] = [
  ["symbol", "Symbol"], ["qty", "Shares"], ["price", "Price"], ["priceChange", "Price chg $"], ["priceChangePct", "Price chg %"], ["value", "Value"],
  ["dayChange", "Day chg $"], ["dayChangePct", "Day chg %"], ["cost", "Cost basis"], ["gain", "Gain/loss $"], ["gainPct", "Gain/loss %"],
];

const when = (t: number) =>
  new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const tone = (v: number | null) => (v == null ? "text-muted" : v >= 0 ? "text-gain" : "text-loss");

export default function PositionsTable({ rows, currency, perUsd, loadedAt }: { rows: PositionRow[]; currency: string; perUsd: number; loadedAt: number | null }) {
  const [sort, setSort] = useState<{ key: Key; up: boolean }>({ key: "value", up: false });
  const sorted = [...rows].sort((a, b) => {
    const x = a[sort.key];
    const y = b[sort.key];
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; // unknowns last either way
    const c = typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y);
    return sort.up ? c : -c;
  });
  const money = (v: number | null) => (v == null ? "—" : fmtMoney(v * perUsd, currency));
  const pct = (v: number | null) => (v == null ? "—" : fmtPct(v, true));
  const cell = "px-3 py-3 text-right whitespace-nowrap";

  return (
    <section className="rounded-2xl bg-surface border border-foreground/5 overflow-hidden">
      <div className="px-6 pt-5 pb-3">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Positions</h2>
        <p className="mt-1 text-xs text-muted">
          {loadedAt && `Loaded ${when(loadedAt)}, Melbourne time. `}
          Prices can include extended and overnight trading, so they may differ from Schwab&apos;s website when the market is closed.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="px-6 pb-6 text-sm text-muted">No positions in this account.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="text-xs text-muted">
              <tr className="border-y border-foreground/5">
                {COLUMNS.map(([key, label]) => {
                  const active = sort.key === key;
                  return (
                    <th
                      key={key}
                      scope="col"
                      aria-sort={active ? (sort.up ? "ascending" : "descending") : undefined}
                      className={`font-medium whitespace-nowrap ${key === "symbol" ? "text-left pl-6 pr-3 sticky left-0 bg-surface" : "text-right px-3 last:pr-6"}`}
                    >
                      <button
                        type="button"
                        onClick={() => setSort({ key, up: active ? !sort.up : key === "symbol" })}
                        className={`py-2.5 hover:text-foreground ${active ? "text-foreground" : ""}`}
                      >
                        {/* Before the label, so right-aligned headings line up with their numbers. */}
                        {active && <span aria-hidden>{sort.up ? "↑" : "↓"} </span>}
                        {label}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/5">
              {sorted.map((r) => (
                <tr key={r.symbol}>
                  <td className="pl-6 pr-3 py-3 sticky left-0 bg-surface">
                    {r.chartable ? (
                      <Link href={`/portfolio/markets/stock/${encodeURIComponent(r.symbol)}`} className="font-semibold hover:text-accent">{r.symbol}</Link>
                    ) : (
                      <span className="font-semibold">{r.symbol}</span>
                    )}
                    <div className="text-xs text-muted max-w-36 truncate" title={r.name}>{r.name}</div>
                  </td>
                  <td className={cell}>{fmtQty(r.qty)}</td>
                  <td className={cell}>
                    {fmtPrice(r.price)}
                    {r.lastAt != null && (
                      <div
                        className="text-xs text-muted"
                        title={`Last trade ${fmtPrice(r.lastUsd)}${r.regularUsd != null ? `, regular hours ${fmtPrice(r.regularUsd)}` : ""}`}
                      >
                        {when(r.lastAt)}
                      </div>
                    )}
                  </td>
                  <td className={`${cell} ${tone(r.priceChange)}`}>{r.priceChange == null ? "—" : fmtMoney(r.priceChange)}</td>
                  <td className={`${cell} ${tone(r.priceChangePct)}`}>{pct(r.priceChangePct)}</td>
                  <td className={`${cell} font-medium`}>{money(r.value)}</td>
                  <td className={`${cell} ${tone(r.dayChange)}`}>{money(r.dayChange)}</td>
                  <td className={`${cell} ${tone(r.dayChangePct)}`}>{pct(r.dayChangePct)}</td>
                  <td className={cell}>{money(r.cost)}</td>
                  <td className={`${cell} ${tone(r.gain)}`}>{money(r.gain)}</td>
                  <td className={`${cell} pr-6 ${tone(r.gainPct)}`}>{pct(r.gainPct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
