"use client";

import { useMemo, useState } from "react";
import { CASH_KEY, drift, planDeploy, type Targets } from "@/lib/analysis/allocation";
import type { DeskRadar, DeskScore } from "@/lib/desk/types";
import { fmtPct, fmtPrice } from "@/lib/portfolio/format";
import { BOT_SYMBOL } from "@/lib/portfolio/types";
import AskClaude from "../AskClaude";
import { num } from "../order";
import { assetHref, go, href, refresh, send, useData, useQuery } from "../store";
import { Choice, Go, money, Show, tone, whole } from "../ui";

const VIEWS = [["scores", "Scores"], ["plan", "Invest new money"], ["risk", "Risk"]] as const;
type View = (typeof VIEWS)[number][0];
const idOf = (s: Pick<DeskScore, "market" | "symbol">) => `${s.market}:${s.symbol}`;
const label = (key: string) => (key === CASH_KEY ? "Cash and stablecoins" : key === BOT_SYMBOL ? "Trading bot" : key);
const COUNT = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];

export function scoreSentence(scores: DeskScore[]): string {
  if (!scores.length) return "Nothing to score yet.";
  const strong = scores.filter((s) => s.score >= 70);
  const near = [...(strong.length ? strong : scores)].filter((s) => s.levels.length).sort((a, b) => Math.abs(a.levels[0].awayPct) - Math.abs(b.levels[0].awayPct))[0];
  const first = strong.length === 1 ? `${strong[0].name} is in a strong buy zone.` : `${COUNT[strong.length] ?? strong.length} assets are in a strong buy zone.`;
  return near ? `${first} ${strong.length === 1 ? "Its" : `${near.name} is the closest to a buying level, and its`} first level is ${Math.abs(near.levels[0].awayPct).toFixed(1)}% away.` : first;
}

function Scores({ d, picked }: { d: DeskRadar; picked: DeskScore | undefined }) {
  const pick = (s: DeskScore) => (window.matchMedia("(max-width: 800px)").matches ? go(assetHref(idOf(s))) : go(href({ page: "radar", a: idOf(s) }), true));
  return (
    <>
      <div className="dk-scroll">
        <table className="dk-table dk-numbers dk-scores">
          <thead><tr><th scope="col">Asset</th><th scope="col">Dip score</th><th scope="col">Price</th><th scope="col">RSI, day / week</th><th scope="col">200-day average</th><th scope="col">From 1-year high</th></tr></thead>
          <tbody>{d.scores.map((s) => (
            <tr key={idOf(s)} aria-selected={picked === s}>
              <th scope="row"><button type="button" onClick={() => pick(s)}><b>{s.name}</b><small>{s.symbol}{!s.held && (s.watched ? ", watching" : ", target")}</small></button></th>
              <td><div className="dk-gauge"><span className="dk-score">{s.score}</span><span><span className="dk-meter"><span style={{ width: `${s.score}%` }} /></span><small>{s.zone}</small></span></div></td>
              <td>{fmtPrice(s.priceUsd)}</td>
              <td>{s.rsiDaily?.toFixed(0) ?? "None"} / {s.rsiWeekly?.toFixed(0) ?? "None"}</td>
              <td className={tone(s.vs200Pct)}>{s.vs200Pct == null ? "Too new" : fmtPct(s.vs200Pct, true)}</td>
              <td>{s.fromHighPct == null ? "Too new" : fmtPct(s.fromHighPct, true)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {d.unscored.length > 0 && <p className="dk-soft">Not scored: {d.unscored.map((u) => `${u.key} (${u.message})`).join(", ")}.</p>}
      <p className="dk-soft dk-small dk-measure">The dip score runs from 0 to 100. It combines daily and weekly RSI, distance below the 50 and 200-day averages, Bollinger position, the drop from the 1-year high and the last week&apos;s move. Higher means a bigger dip. It&apos;s a starting point for your own decisions, not financial advice.</p>
    </>
  );
}

function Detail({ s }: { s: DeskScore }) {
  return (
    <section>
      <h2>{s.name}</h2>
      <p className="dk-soft">{fmtPrice(s.priceUsd)}, {s.zone.toLowerCase()}</p>
      {s.notes.map((n) => <p key={n} className="dk-warn">{n}</p>)}
      <h3>Where to buy</h3>
      {s.levels.length === 0 && <p className="dk-soft">There&apos;s no clear buying level below the price.</p>}
      {s.levels.map((l) => <div key={l.priceUsd} className="dk-level"><span>{fmtPrice(l.priceUsd)}</span><span className="dk-soft">{fmtPct(l.awayPct, true)}</span><small className="dk-soft">{l.why}</small></div>)}
      {s.market === "stock" && <Go className="dk-primary" to={href({ page: "buy", symbol: s.symbol })}>Buy {s.symbol}</Go>}
      {s.market === "crypto" && <Go className="dk-option" to={assetHref(idOf(s))}>See the chart</Go>}
    </section>
  );
}

type Row = { id: number; key: string; pct: string };
const rowsOf = (t: Targets): Row[] => Object.entries(t).sort((a, b) => b[1] - a[1]).map(([key, pct], id) => ({ id, key, pct: String(pct) }));

/** Today's mix in whole percents that add up to exactly 100. */
export function currentMix(shares: { key: string; currentPct: number }[]): Targets {
  const mix = shares.map((s) => ({ key: s.key, pct: Math.round(s.currentPct) })).filter((s) => s.pct > 0);
  const largest = mix.reduce<(typeof mix)[number] | null>((a, b) => (a && a.pct >= b.pct ? a : b), null);
  if (largest) largest.pct += 100 - mix.reduce((a, b) => a + b.pct, 0);
  return Object.fromEntries(mix.map((m) => [m.key, m.pct]));
}

function Plan({ d }: { d: DeskRadar }) {
  const saved = Object.keys(d.targets).length > 0;
  const now = useMemo(() => new Map(drift(d.positions, d.targets).map((r) => [r.key, r])), [d]);
  const [rows, setRows] = useState<Row[]>(() => rowsOf(d.targets));
  const [from, setFrom] = useState(() => JSON.stringify(d.targets));
  if (from !== JSON.stringify(d.targets)) {
    setFrom(JSON.stringify(d.targets));
    setRows(rowsOf(d.targets)); // saved, here or elsewhere: show what was stored
  }
  const [amount, setAmount] = useState("1000");
  const [lean, setLean] = useState(true);
  const [note, setNote] = useState<{ ok: boolean; message?: string } | null>(null);

  const typed = useMemo(() => {
    const t: Targets = {};
    for (const r of rows) {
      const k = r.key.trim().toUpperCase();
      if (k && num(r.pct) > 0) t[k] = (t[k] ?? 0) + num(r.pct);
    }
    return t;
  }, [rows]);
  const total = Object.values(typed).reduce((a, b) => a + b, 0);
  const complete = Math.abs(total - 100) <= 0.5;
  // Until there are targets that add up, fall back to the saved ones, then to today's mix.
  const used = complete ? typed : saved ? d.targets : Object.fromEntries(d.positions.map((p) => [p.key, (p.valueUsd / d.totalUsd) * 100]));
  const usd = num(amount) / d.perUsd;
  const plan = usd > 0 ? planDeploy(usd, d.positions, used, { useTilt: lean }) : [];
  const stocks = new Set(d.scores.filter((s) => s.market === "stock").map((s) => s.symbol));
  const edit = (id: number, p: Partial<Row>) => setRows(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));

  return (
    <>
      <h1 className="dk-say">{plan.length ? `Put ${whole(num(amount), d.currency)} to work, starting with ${plan.slice(0, 2).map((l) => label(l.key)).join(" and ")}.` : "Enter an amount to see a plan."}</h1>
      <div className="dk-controls">
        <label className="dk-inline">Money to invest ({d.currency})<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <button type="button" className="dk-option" aria-pressed={lean} onClick={() => setLean(!lean)}>Lean toward dips</button>
      </div>
      <div className="dk-split">
        <section>
          <h2>What to buy</h2>
          <table className="dk-table dk-numbers">
            <thead><tr><th scope="col">Asset</th><th scope="col">Amount</th><th scope="col">Dip score</th><th scope="col">After / target</th></tr></thead>
            <tbody>{plan.map((l) => (
              <tr key={l.key}>
                <th scope="row">{label(l.key)} {stocks.has(l.key) && l.amountUsd >= 1 && <Go to={href({ page: "buy", symbol: l.key, amount: (Math.floor(l.amountUsd * 100) / 100).toFixed(2) })}>Buy</Go>}</th>
                <td><b>{money(l.amountUsd * d.perUsd, d.currency)}</b></td><td className="dk-soft">{l.dipScore ?? ""}</td><td className="dk-soft">{l.afterPct.toFixed(1)}% / {l.targetPct.toFixed(1)}%</td>
              </tr>
            ))}</tbody>
          </table>
          <p className="dk-soft">Fills whatever is furthest under target first. It never suggests selling.{!complete && (saved ? " Using your saved targets until the new ones add up to 100%." : " You have no targets yet, so it keeps today's mix.")}</p>
        </section>
        <section>
          <h2>Your targets</h2>
          <form className="dk-stack" onSubmit={async (e) => {
            e.preventDefault();
            const r = await send("act/targets", { key: rows.map((x) => x.key), pct: rows.map((x) => x.pct) });
            setNote(r);
            if (r.ok) refresh("radar", "ideas");
          }}>
            {rows.map((r) => {
              const pct = now.get(r.key.trim().toUpperCase())?.currentPct;
              return (
                <div key={r.id} className="dk-target">
                  <input aria-label="Asset" value={r.key} maxLength={15} placeholder="Ticker" onChange={(e) => edit(r.id, { key: e.target.value.toUpperCase() })} />
                  <input aria-label={`Target for ${r.key || "this asset"}, percent`} inputMode="decimal" value={r.pct} onChange={(e) => edit(r.id, { pct: e.target.value })} />
                  <span>%</span><span className="dk-soft">{pct == null ? "" : `now ${pct.toFixed(1)}%`}</span>
                  <button type="button" aria-label={`Remove ${r.key || "this row"}`} onClick={() => setRows(rows.filter((x) => x.id !== r.id))}>×</button>
                </div>
              );
            })}
            <div className="dk-choice">
              <button type="button" className="dk-option" onClick={() => setRows([...rows, { id: Math.max(-1, ...rows.map((r) => r.id)) + 1, key: rows.some((r) => r.key === CASH_KEY) ? "" : CASH_KEY, pct: "" }])}>Add an asset</button>
              <button type="button" className="dk-option" onClick={() => setRows(rowsOf(currentMix(drift(d.positions, {}))))}>Start from today&apos;s mix</button>
            </div>
            <div className="dk-item"><span className={complete || !rows.length ? "dk-soft" : "dk-down"}>Total {total.toFixed(1)}%</span><button className="dk-primary">Save targets</button></div>
            {note?.message && <p role="status" className={note.ok ? "dk-up" : "dk-down"}>{note.message}</p>}
            <p className="dk-soft dk-small">CASH covers your cash accounts and stablecoins together.</p>
          </form>
        </section>
      </div>
    </>
  );
}

function Risk({ d }: { d: DeskRadar }) {
  const r = d.risk;
  const some = (v: number | null, sign = false) => (v == null ? "Unknown" : fmtPct(v, sign));
  const ratio = (v: number | null) => v?.toFixed(2).replace("-", "−") ?? "unknown";
  const top = [...r.perAsset].sort((a, b) => b.weightPct - a.weightPct)[0];
  const facts: [string, string, string, number?][] = [
    ["Yearly swing", some(r.volatilityPct), "Today's mix over the last year"],
    ["Worst drop in a year", some(r.maxDrawdownPct, true), `Now ${some(r.currentDrawdownPct, true)} from its peak`, -1],
    ["1-year return", some(r.returnPct, true), `Sharpe ${ratio(r.sharpe)}, Sortino ${ratio(r.sortino)}`, r.returnPct ?? 0],
    ["Biggest holding", `${r.top1Pct.toFixed(0)}%`, `Behaves like ${r.effectivePositions.toFixed(1)} equal holdings`],
    ["Top 3 holdings", `${r.top3Pct.toFixed(0)}%`, "Of the portfolio"],
    ["Cash and stablecoins", `${d.totalUsd > 0 ? ((d.cashUsd / d.totalUsd) * 100).toFixed(1) : "0"}%`, money(d.cashUsd * d.perUsd, d.currency)],
    ["DeFi loans", money(d.debtUsd * d.perUsd, d.currency), `${d.totalUsd > 0 ? ((-d.debtUsd / d.totalUsd) * 100).toFixed(1) : "0"}% of what you own`, d.debtUsd],
    ["Against your record", some(d.vsPeakPct, true), "Saved days, counting money you added", d.vsPeakPct ?? 0],
  ];
  const swings = r.perAsset.filter((a) => a.volatilityPct != null && a.volatilityPct > 0).sort((a, b) => b.volatilityPct! - a.volatilityPct!);
  const most = swings[0]?.volatilityPct ?? 1;
  return (
    <>
      <h1 className="dk-say">
        {r.volatilityPct == null ? "There isn't enough price history to measure your risk yet." : `Your mix swings about ${r.volatilityPct.toFixed(0)}% a year.${r.maxDrawdownPct == null ? "" : ` Its worst drop in the last year was ${Math.abs(r.maxDrawdownPct).toFixed(1)}%.`}${top ? ` ${label(top.key)} is the biggest part, at ${top.weightPct.toFixed(0)}%.` : ""}`}
      </h1>
      <dl className="dk-held dk-plain">{facts.map(([k, v, n, t]) => <div key={k}><dt>{k}</dt><dd className={t ? tone(t) : undefined}>{v}</dd><small className="dk-soft">{n}</small></div>)}</dl>
      <div className="dk-split">
        <section>
          <h2>How much each one swings in a year</h2>
          {swings.map((a) => (
            <div key={a.key} className="dk-swing"><span>{label(a.key)}</span><span><i style={{ width: `${(a.volatilityPct! / most) * 100}%` }} /></span><span>{a.volatilityPct!.toFixed(0)}%</span><span className="dk-soft">{a.weightPct.toFixed(1)}% held</span></div>
          ))}
        </section>
        <section>
          <h2>How your assets move together</h2>
          {r.correlation.keys.length < 2 ? <p className="dk-soft">This needs at least two assets with price history.</p> : (
            <>
              <div className="dk-scroll"><table className="dk-matrix">
                <thead><tr><td />{r.correlation.keys.map((k) => <th key={k} scope="col">{k}</th>)}</tr></thead>
                <tbody>{r.correlation.keys.map((k, i) => (
                  <tr key={k}><th scope="row">{k}</th>{r.correlation.matrix[i].map((v, j) => (
                    <td key={j} style={i === j || v == null ? undefined : { background: `color-mix(in srgb, var(--accent) ${Math.max(0, Math.round(v * 42))}%, transparent)` }}>{v == null ? "" : v.toFixed(2).replace("-", "−")}</td>
                  ))}</tr>
                ))}</tbody>
              </table></div>
              <p className="dk-soft">Near 1 means they rise and fall together. Stronger purple means a closer link.</p>
            </>
          )}
        </section>
      </div>
      {d.hasBot && <p className="dk-soft">These figures leave out your trading bot, which has no price history to measure.</p>}
    </>
  );
}

export default function Radar() {
  const q = useQuery();
  const radar = useData<DeskRadar>("radar");
  const asked = q.get("view");
  const view: View = asked === "plan" || asked === "risk" ? asked : "scores";
  const d = radar.data;
  const picked = d && (d.scores.find((s) => idOf(s) === q.get("a")) ?? d.scores[0]);
  return (
    <div className="dk-body dk-two">
      <main className="dk-main">
        <Choice label="View" value={view} options={VIEWS} onPick={(v) => go(href({ page: "radar", view: v === "scores" ? undefined : v }), true)} />
        <Show from={radar} what="your scores">
          {(x) => (
            <>
              {x.notices.map((n) => <p key={n} className="dk-note">{n}</p>)}
              {view === "plan" ? <Plan d={x} /> : view === "risk" ? <Risk d={x} /> : <><h1 className="dk-say">{scoreSentence(x.scores)}</h1><Scores d={x} picked={picked} /></>}
            </>
          )}
        </Show>
      </main>
      <aside className="dk-aside dk-order" aria-label="Details">
        {view === "scores" && picked && <Detail s={picked} />}
        {d && <AskClaude enabled={d.ai} />}
      </aside>
    </div>
  );
}
