"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { CASH_KEY, planDeploy, type AllocationPosition, type Targets } from "@/lib/analysis/allocation";
import { fmtMoney } from "@/lib/portfolio/format";

/**
 * "I have $X to invest — where should it go?" Runs entirely in the browser
 * on data the page already has, so it updates as you type.
 */
export default function DeployPlanner({
  positions,
  targets,
  usingCurrentMix,
  currency,
  perUsd,
  stocks,
}: {
  positions: AllocationPosition[];
  targets: Targets;
  /** True when no targets are saved and the current mix stands in for them. */
  usingCurrentMix: boolean;
  currency: string;
  perUsd: number; // display-currency units per USD
  /** Tickers that can be bought at Schwab. */
  stocks: string[];
}) {
  const [amount, setAmount] = useState("1000");
  const [useTilt, setUseTilt] = useState(true);

  const amountDisplay = Number(amount.replace(/[,\s]/g, ""));
  const plan = useMemo(
    () => (amountDisplay > 0 ? planDeploy(amountDisplay / perUsd, positions, targets, { useTilt }) : []),
    [amountDisplay, perUsd, positions, targets, useTilt],
  );

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Deploy new money</h2>
          <p className="text-xs text-muted mt-1 max-w-xl">
            Fills whatever is under target first, leaning toward assets in a dip. Never suggests selling.
            {usingCurrentMix && " No targets saved yet, so your current mix is used — set targets below."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">Amount ({currency})</span>
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-32 text-sm font-mono px-3 py-1.5 rounded-md bg-surface-2/60 border border-foreground/10 text-right tabular-nums"
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={useTilt} onChange={(e) => setUseTilt(e.target.checked)} />
            Lean toward dips
          </label>
        </div>
      </div>

      {plan.length === 0 ? (
        <p className="mt-4 text-sm text-muted">Enter an amount to see a plan.</p>
      ) : (
        <table className="w-full mt-4 text-sm">
          <thead className="text-xs text-muted">
            <tr className="border-b border-foreground/5">
              <th scope="col" className="py-2 text-left font-medium">Buy</th>
              <th scope="col" className="py-2 text-right font-medium">Amount</th>
              <th scope="col" className="py-2 text-right font-medium">Dip score</th>
              <th scope="col" className="py-2 text-right font-medium">After / target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-foreground/5">
            {plan.map((l) => (
              <tr key={l.key}>
                <td className="py-2 font-semibold">{l.key === CASH_KEY ? "Cash & stables" : l.key}
                  {stocks.includes(l.key) && l.amountUsd >= 1 && (
                    <Link
                      href={`/portfolio/stocks/buy?symbol=${encodeURIComponent(l.key)}&amount=${(Math.floor(l.amountUsd * 100) / 100).toFixed(2)}`}
                      className="ml-2 text-xs font-normal text-accent hover:underline"
                    >
                      Buy
                    </Link>
                  )}
                </td>
                <td className="py-2 text-right tabular-nums">{fmtMoney(l.amountUsd * perUsd, currency)}</td>
                <td className="py-2 text-right tabular-nums text-muted">{l.dipScore ?? "—"}</td>
                <td className="py-2 text-right tabular-nums text-muted">
                  {l.afterPct.toFixed(1)}% / {l.targetPct.toFixed(1)}%
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
