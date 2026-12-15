"use client";

import type { ReactNode } from "react";
import type { AlertSettings } from "@/lib/alerts/rules";
import type { DeskAlerts } from "@/lib/desk/types";
import { fmtPrice } from "@/lib/portfolio/format";
import { refresh, send, useData, useQuery } from "../store";
import { Ask, Save, Show } from "../ui";

const saved = () => refresh("alerts");

function Toggle({ name, on, title, children }: { name: string; on: boolean; title: string; children: ReactNode }) {
  return (
    <div className="dk-toggle">
      <input id={`al-${name}`} name={name} type="checkbox" defaultChecked={on} />
      <div><label htmlFor={`al-${name}`}><b>{title}</b></label><div className="dk-soft">{children}</div></div>
    </div>
  );
}

function Num({ name, value, label, step = "1" }: { name: string; value: number; label: string; step?: string }) {
  return <input className="dk-num" name={name} type="number" step={step} defaultValue={value} aria-label={label} />;
}

function Rules({ s }: { s: AlertSettings }) {
  return (
    <Save to="alerts" button="Save alerts" onSaved={saved}>
      {/* The key redraws the fields with the saved values, which may have been tidied up. */}
      <div key={JSON.stringify({ ...s, levels: 0 })} className="dk-stack">
      <Toggle name="buyZone" on={s.buyZone} title="Strong buy zone">When something you own, target or watch first reaches a dip score of 70.</Toggle>
      <Toggle name="bigDip" on={s.bigDip} title="Big dip">BTC, ETH or a stock falls <Num name="majorsDipPct" value={s.majorsDipPct} label="Fall for BTC, ETH and stocks, percent" />% in 7 days, or another coin falls <Num name="othersDipPct" value={s.othersDipPct} label="Fall for other coins, percent" />%.</Toggle>
      <Toggle name="loan" on={s.loan} title="DeFi loan">Your debt passes <Num name="loanLtvPct" value={s.loanLtvPct} label="Debt compared with collateral, percent" />% of its collateral. Each protocol has its own limit, so set this below yours.</Toggle>
      <Toggle name="depeg" on={s.depeg} title="Stablecoin slipping">One you hold falls below $<Num name="depegBelow" value={s.depegBelow} step="0.001" label="Lowest stablecoin price, in dollars" /></Toggle>
      <Toggle name="botLoss" on={s.botLoss} title="Trading bot losing money">Down <Num name="botLossPct" value={s.botLossPct} label="Bot loss, percent" />% in 24 hours, and again at each further step that size.</Toggle>
      <Toggle name="botLiquidation" on={s.botLiquidation} title="Trading bot close to liquidation">The price comes within <Num name="botLiquidationPct" value={s.botLiquidationPct} label="Distance to liquidation, percent" />% of closing a position by force.</Toggle>
      <Toggle name="housekeeping" on={s.housekeeping} title="Housekeeping">A source keeps failing, your Schwab sign-in is about to run out, or Claude reaches 80% of its budget.</Toggle>
      </div>
    </Save>
  );
}

export default function Alerts() {
  const q = useQuery();
  const alerts = useData<DeskAlerts>("alerts");
  const d = alerts.data;
  return (
    <div className="dk-body dk-two">
      <main className="dk-main">
        <h1 className="dk-say">What should Telegram tell you about?</h1>
        <Show from={alerts} what="your alerts">
          {(x) => <Rules s={x.settings} />}
        </Show>
      </main>
      <aside className="dk-aside dk-order" aria-label="Price alerts">
        {d && (
          <>
            <section>
              <h2>Price alerts</h2>
              <p className="dk-soft">Each one is sent once.</p>
              <Save key={q.toString()} to="alert-add" button="Add it" clear onSaved={saved}>
                <div className="dk-fields">
                  <label>Market<select name="market" defaultValue={q.get("market") ?? "crypto"}><option value="crypto">Crypto</option><option value="stock">Stock</option></select></label>
                  <label>Ticker<input name="symbol" required maxLength={15} defaultValue={q.get("symbol") ?? ""} placeholder="BTC" /></label>
                  <label>When it<select name="direction" defaultValue="below"><option value="below">falls to</option><option value="above">rises to</option></select></label>
                  <label>Price in US dollars<input name="price" required type="number" step="any" min="0" defaultValue={q.get("price") ?? ""} /></label>
                </div>
              </Save>
              {d.settings.levels.map((l) => (
                <div key={l.id} className="dk-item"><span className={l.firedAt ? "dk-soft" : undefined}><b>{l.symbol}</b> {l.direction === "below" ? "falls to" : "rises to"} {fmtPrice(l.price)}{l.firedAt && ", sent"}</span>
                  <Ask what={`Remove the ${l.symbol} alert`} label="Remove" yes="Yes, remove it" run={async () => { const r = await send("act/alert-remove", { id: l.id }); if (r.ok) saved(); return r; }} /></div>
              ))}
            </section>
            <section>
              <h2>Telegram</h2>
              <p className="dk-soft">{d.telegram ? "Your bot is connected. Alerts are checked every hour, and the trading bot every 5 minutes. Between 10 pm and 7 am they arrive without a sound." : "Your bot isn't connected yet."}</p>
              {d.telegram && <Save to="alert-test" button="Send a test message" onSaved={() => {}}>{null}</Save>}
            </section>
          </>
        )}
      </aside>
    </div>
  );
}
