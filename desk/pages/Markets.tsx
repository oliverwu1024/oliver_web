"use client";

import { useState } from "react";
import type { DeskMarkets } from "@/lib/desk/types";
import { fmtPrice } from "@/lib/portfolio/format";
import { assetHref, refresh, send, useData } from "../store";
import { Ask, Choice, Go, percent, Save, Show, tone } from "../ui";

const saved = () => refresh("markets", "radar", "ideas", "asset");

export default function Markets() {
  const markets = useData<DeskMarkets>("markets");
  const [market, setMarket] = useState<"stock" | "crypto">("stock");
  return (
    <div className="dk-body dk-two">
      <main className="dk-main">
        <Choice label="Market" value={market} options={[["stock", "Stocks"], ["crypto", "Crypto"]]} onPick={setMarket} />
        <Show from={markets} what="prices">
          {(d) => d.groups.filter((g) => g.market === market).map((g) => (
            <section key={g.title}>
              <h2>{g.title}</h2>
              <ul className="dk-tiles">
                {g.items.map((i) => (
                  <li key={i.symbol}><Go to={assetHref(`${g.market}:${i.symbol}`)}><span><b>{i.symbol}</b><small className="dk-soft">{i.name}</small></span>{i.priceUsd != null && <span className="dk-right">{fmtPrice(i.priceUsd)}<small className={tone(i.changePct)}>{percent(i.changePct)}</small></span>}</Go></li>
                ))}
              </ul>
            </section>
          ))}
        </Show>
      </main>
      <aside className="dk-aside dk-order" aria-label="Watchlist">
        <section>
          <h2>Watchlist</h2>
          <p className="dk-soft">These count in your radar, alerts and briefs.</p>
          {markets.data?.watching.map((w) => (
            <div key={`${w.market}:${w.symbol}`} className="dk-item">
              <div><b><Go to={assetHref(`${w.market}:${w.symbol}`)}>{w.name}</Go></b><div className="dk-soft">{w.priceUsd == null ? "No price right now" : fmtPrice(w.priceUsd)}{w.score != null && `, dip score ${w.score}`}</div></div>
              <Ask what={`Stop watching ${w.symbol}`} label="Remove" yes="Yes, remove it" run={async () => { const r = await send("act/unwatch", { market: w.market, symbol: w.symbol }); if (r.ok) saved(); return r; }} />
            </div>
          ))}
          <Save to="watch" button="Watch it" clear onSaved={saved}>
            <div className="dk-fields">
              <label>Market<select name="market" defaultValue="stock"><option value="stock">Stock</option><option value="crypto">Crypto</option></select></label>
              <label>Ticker<input name="symbol" required maxLength={15} placeholder="NVDA" /></label>
            </div>
          </Save>
        </section>
      </aside>
    </div>
  );
}
