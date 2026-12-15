"use client";

import { useActionState } from "react";
import type { AlertSettings } from "@/lib/alerts/rules";
import type { ActionState } from "@/lib/portfolio/cash-shared";
import { addLevel, sendTest, updateAlerts } from "./actions";

const inputCls = "text-sm px-2 py-1 rounded-md bg-surface-2/60 border border-foreground/10 text-foreground";
const buttonCls = "text-sm px-4 py-1.5 rounded-md bg-accent text-white disabled:opacity-50";

function Status({ state }: { state: ActionState }) {
  return <p role="status" className={`text-sm ${state.message && !state.ok ? "text-loss" : "text-muted"}`}>{state.message}</p>;
}

function Num({ name, value, label, step = "1" }: { name: string; value: number; label: string; step?: string }) {
  return <input name={name} type="number" step={step} defaultValue={value} aria-label={label} className={`${inputCls} w-20 tabular-nums`} />;
}

function Toggle({ name, on, title, children }: { name: string; on: boolean; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 py-3">
      <input id={`alert-${name}`} name={name} type="checkbox" defaultChecked={on} className="mt-1 accent-accent" />
      <div>
        <label htmlFor={`alert-${name}`} className="text-sm font-semibold">{title}</label>
        <div className="mt-1 text-sm text-muted flex flex-wrap items-center gap-x-2 gap-y-1">{children}</div>
      </div>
    </div>
  );
}

export function SettingsForm({ s }: { s: AlertSettings }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(updateAlerts, { ok: false });
  return (
    // The key remounts the form with the saved (cleaned) values after each save.
    <form key={JSON.stringify({ ...s, levels: 0 })} action={action}>
      <div className="divide-y divide-foreground/5">
        <Toggle name="buyZone" on={s.buyZone} title="Strong buy zone">When an asset you hold, target or watch first reaches a dip score of 70.</Toggle>
        <Toggle name="bigDip" on={s.bigDip} title="Big dip">
          BTC, ETH or a stock down <Num name="majorsDipPct" value={s.majorsDipPct} label="BTC, ETH and stocks drop, %" />% in 7 days, other coins{" "}
          <Num name="othersDipPct" value={s.othersDipPct} label="Other assets drop, %" />%
        </Toggle>
        <Toggle name="loan" on={s.loan} title="DeFi loan">
          Debt above <Num name="loanLtvPct" value={s.loanLtvPct} label="Loan to collateral limit, %" />% of its collateral. Liquidation limits differ by
          protocol, so set this below yours.
        </Toggle>
        <Toggle name="depeg" on={s.depeg} title="Stablecoin off its peg">
          A stablecoin you hold falls below $<Num name="depegBelow" value={s.depegBelow} step="0.001" label="Stablecoin price limit" />
        </Toggle>
        <Toggle name="botLoss" on={s.botLoss} title="Trading bot losing money">
          Down <Num name="botLossPct" value={s.botLossPct} label="Bot loss, %" />% in 24 hours, and again at each further step of the same size.
        </Toggle>
        <Toggle name="botLiquidation" on={s.botLiquidation} title="Trading bot near liquidation">
          The price is within <Num name="botLiquidationPct" value={s.botLiquidationPct} label="Distance to liquidation, %" />% of closing a position by force.
        </Toggle>
        <Toggle name="housekeeping" on={s.housekeeping} title="Housekeeping">A source keeps failing to load, your Schwab login is about to expire, or AI spend reaches 80% of the cap.</Toggle>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button disabled={pending} className={buttonCls}>{pending ? "Saving…" : "Save alerts"}</button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function LevelForm() {
  const [state, action, pending] = useActionState<ActionState, FormData>(addLevel, { ok: false });
  return (
    <form action={action} className="mt-4 flex flex-wrap items-center gap-2">
      <select name="market" aria-label="Market" className={inputCls}>
        <option value="crypto">Crypto</option>
        <option value="stock">Stock</option>
      </select>
      <input name="symbol" required maxLength={15} placeholder="BTC" aria-label="Ticker" className={`${inputCls} w-24 uppercase`} />
      <select name="direction" aria-label="Direction" className={inputCls}>
        <option value="below">falls to</option>
        <option value="above">rises to</option>
      </select>
      <input name="price" required type="number" step="any" min="0" placeholder="Price (USD)" aria-label="Price in USD" className={`${inputCls} w-32`} />
      <button disabled={pending} className={buttonCls}>Add</button>
      <Status state={state} />
    </form>
  );
}

export function TestButton({ enabled }: { enabled: boolean }) {
  const [state, action, pending] = useActionState<ActionState>(sendTest, { ok: false });
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <button disabled={!enabled || pending} className={buttonCls}>{pending ? "Sending…" : "Send a test message"}</button>
      <Status state={state} />
    </form>
  );
}
