import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { aiConfigured } from "@/lib/ai/client";
import { BOT_SYMBOL } from "@/lib/portfolio/types";
import { isOwner } from "@/lib/portfolio/access";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { fmtMoney, fmtPct } from "@/lib/portfolio/format";
import { CASH_KEY, drift, type Targets } from "@/lib/analysis/allocation";
import { loadInsights } from "@/lib/analysis/load";
import { DemoNotice } from "../_components/Notices";
import Tile from "../_components/Tile";
import AskBox from "./AskBox";
import DeployPlanner from "./DeployPlanner";
import RadarTable from "./RadarTable";
import TargetsEditor from "./TargetsEditor";

export const metadata: Metadata = { title: "Insights · Portfolio" };
export const maxDuration = 300; // the Ask box runs tools and web searches

const num = (v: number | null, digits = 2) => (v == null ? "—" : v.toFixed(digits));
const pct = (v: number | null, signed = false) => (v == null ? "—" : fmtPct(v, signed));

function corrClass(v: number | null) {
  if (v == null) return "text-muted";
  if (v >= 0.8) return "bg-loss/20";
  if (v >= 0.5) return "bg-loss/10";
  if (v <= 0) return "bg-gain/15";
  return "";
}

export default async function InsightsPage() {
  await connection();
  if (!(await isOwner())) notFound();

  const [d, fx] = await Promise.all([loadInsights(), getDisplayFx()]);
  const { currency, perUsd } = fx;
  const r = d.risk;

  // Until targets are saved, the current mix (rounded) stands in for them.
  const hasTargets = Object.keys(d.targets).length > 0;
  const plannerTargets: Targets = hasTargets
    ? d.targets
    : Object.fromEntries(d.positions.map((p) => [p.key, (p.valueUsd / d.totalUsd) * 100]));

  return (
    <>
      {d.demo && <DemoNotice what="Placeholder holdings — connect wallets to see real insights." />}
      {d.sourcesFailing.length > 0 && (
        <p className="p-3 rounded-xl border border-loss/30 bg-loss/10 text-sm">
          Some sources failed ({d.sourcesFailing.join(", ")}), so these numbers are incomplete.
        </p>
      )}

      {d.positions.some((p) => p.key === BOT_SYMBOL) && (
        <p className="text-xs text-muted">The risk figures leave out your trading bot, which has no price history to measure. See the Bot tab.</p>
      )}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Tile label="Volatility (1y, annual)" sub={<span className="text-muted">Current mix over the last year</span>}>
          {pct(r.volatilityPct)}
        </Tile>
        <Tile
          label="Worst drop (1y)"
          sub={<span className="text-muted">Now {pct(r.currentDrawdownPct, true)} from peak</span>}
        >
          <span className="text-loss">{pct(r.maxDrawdownPct, true)}</span>
        </Tile>
        <Tile
          label="1y return of this mix"
          sub={<span className="text-muted">Sharpe {num(r.sharpe)} · Sortino {num(r.sortino)}</span>}
        >
          <span className={(r.returnPct ?? 0) >= 0 ? "text-gain" : "text-loss"}>{pct(r.returnPct, true)}</span>
        </Tile>
        <Tile
          label="Concentration"
          sub={<span className="text-muted">Behaves like {r.effectivePositions.toFixed(1)} equal positions</span>}
        >
          {r.top1Pct.toFixed(0)}% <span className="text-sm font-normal text-muted">in top asset</span>
        </Tile>
        <Tile label="Cash & stables" sub={<span className="text-muted">{fmtMoney(d.cashUsd * perUsd, currency)}</span>}>
          {d.totalUsd > 0 ? ((d.cashUsd / d.totalUsd) * 100).toFixed(1) : "0"}%
        </Tile>
        <Tile
          label="DeFi debt"
          sub={<span className="text-muted">{d.totalUsd > 0 ? ((-d.debtUsd / d.totalUsd) * 100).toFixed(1) : "0"}% of assets</span>}
        >
          <span className={d.debtUsd < 0 ? "text-loss" : ""}>{fmtMoney(d.debtUsd * perUsd, currency)}</span>
        </Tile>
        <Tile label="Net worth vs record" sub={<span className="text-muted">From saved snapshots, incl. deposits</span>}>
          <span className={(d.netWorthVsPeakPct ?? 0) < 0 ? "text-loss" : ""}>{pct(d.netWorthVsPeakPct, true)}</span>
        </Tile>
        <Tile label="Top 3 assets" sub={<span className="text-muted">Share of the portfolio</span>}>
          {r.top3Pct.toFixed(0)}%
        </Tile>
      </div>

      <AskBox enabled={aiConfigured()} />

      <RadarTable rows={d.radar} errors={d.radarErrors} />

      <DeployPlanner
        positions={d.positions}
        targets={plannerTargets}
        usingCurrentMix={!hasTargets}
        stocks={d.radar.filter((r) => r.market === "stock").map((r) => r.key)}
        currency={currency}
        perUsd={perUsd}
      />

      <TargetsEditor drift={drift(d.positions, d.targets)} currency={currency} perUsd={perUsd} />

      <div className="grid lg:grid-cols-2 gap-4">
        <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Volatility by asset</h2>
          <table className="w-full mt-3 text-sm">
            <thead className="text-xs text-muted">
              <tr className="border-b border-foreground/5">
                <th scope="col" className="py-2 text-left font-medium">Asset</th>
                <th scope="col" className="py-2 text-right font-medium">Weight</th>
                <th scope="col" className="py-2 text-right font-medium">Volatility (annual)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/5">
              {[...r.perAsset]
                .sort((a, b) => b.weightPct - a.weightPct)
                .map((a) => (
                  <tr key={a.key}>
                    <td className="py-2 font-semibold">{a.key === CASH_KEY ? "Cash & stables" : a.key}</td>
                    <td className="py-2 text-right tabular-nums">{a.weightPct.toFixed(1)}%</td>
                    <td className="py-2 text-right tabular-nums text-muted">{pct(a.volatilityPct)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>

        <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">How your assets move together</h2>
          <p className="text-xs text-muted mt-1">
            Daily-return correlation over the last year. Near 1 = they rise and fall together (little diversification).
          </p>
          {r.correlation.keys.length < 2 ? (
            <p className="mt-3 text-sm text-muted">Needs at least two assets with price history.</p>
          ) : (
            <div className="overflow-x-auto mt-3">
              <table className="text-xs tabular-nums">
                <thead>
                  <tr>
                    <th />
                    {r.correlation.keys.map((k) => (
                      <th key={k} scope="col" className="px-2 py-1 font-mono font-medium text-muted">{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.correlation.keys.map((row, i) => (
                    <tr key={row}>
                      <th scope="row" className="px-2 py-1 text-left font-mono font-medium text-muted">{row}</th>
                      {r.correlation.matrix[i].map((v, j) => (
                        <td key={j} className={`px-2 py-1 text-center rounded ${i === j ? "text-muted" : corrClass(v)}`}>
                          {v == null ? "—" : v.toFixed(2)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <p className="text-[11px] text-muted">
        Scores and plans are computed from price data with fixed rules — a starting point for your own decisions, not
        financial advice.
      </p>
    </>
  );
}
