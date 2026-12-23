"use client";

import { useMemo, useState } from "react";
import TokenIcon from "@/desk/TokenIcon";
import type { DeskCrypto } from "@/lib/desk/types";
import { chainName, fmtPrice, fmtQty, KIND_LABEL } from "@/lib/portfolio/format";
import { cryptoTotals } from "@/lib/portfolio/totals";
import type { Holding, Range } from "@/lib/portfolio/types";
import { coinOf } from "@/lib/market/symbols";
import { BOT_SYMBOL } from "@/lib/portfolio/types";
import Line from "../Line";
import { assetHref, go, parseAsset, useQuery, useSteady } from "../store";
import Coin from "./Coin";
import { Choice, Go, money, percent, recorded, Show, signed, tone } from "../ui";

/** Recorded every 6 hours, which is too few for a Day view. */
const RANGES: [Range, string][] = [["1w", "Week"], ["1m", "Month"], ["3m", "Quarter"], ["1y", "Year"]];
const VIEWS = { asset: (h: Holding) => h.symbol, chain: (h: Holding) => chainName(h.chain), wallet: (h: Holding) => h.walletLabel, type: (h: Holding) => KIND_LABEL[h.kind] ?? h.kind };
type View = keyof typeof VIEWS;
const MOST = 8;
const SORTS = {
  value: (a: Holding, b: Holding) => Math.abs(b.value) - Math.abs(a.value),
  name: (a: Holding, b: Holding) => a.symbol.localeCompare(b.symbol),
  move: (a: Holding, b: Holding) => Math.abs(b.change24hPct ?? 0) - Math.abs(a.change24hPct ?? 0),
};
type Sort = keyof typeof SORTS;

/** What you own (debts aside) grouped one way, biggest first, with the long tail added together. */
export function groupHoldings(holdings: Holding[], view: View): { name: string; value: number; pct: number }[] {
  const sums = new Map<string, number>();
  for (const h of holdings) if (h.value > 0) sums.set(VIEWS[view](h), (sums.get(VIEWS[view](h)) ?? 0) + h.value);
  const all = [...sums].sort((a, b) => b[1] - a[1]);
  const total = all.reduce((a, [, v]) => a + v, 0);
  const rows = all.slice(0, MOST);
  if (all.length > MOST) rows.push(["Everything else", all.slice(MOST).reduce((a, [, v]) => a + v, 0)]);
  return rows.map(([name, value]) => ({ name, value, pct: (value / total) * 100 }));
}

/** The page of a holding's coin. The trading bot has its own. */
export function coinHref(symbol: string): string | null {
  const s = symbol === BOT_SYMBOL ? null : coinOf(symbol);
  return s && parseAsset(`crypto:${s}`) ? assetHref(`crypto:${s}`) : null;
}

function Finder() {
  const [text, setText] = useState("");
  return (
    <form className="dk-inline" onSubmit={(e) => {
      e.preventDefault();
      const to = coinHref(text.trim());
      if (to) go(to);
    }}>
      <label className="dk-soft" htmlFor="dk-coin-find">Look up a coin</label>
      <input id="dk-coin-find" value={text} onChange={(e) => setText(e.target.value)} placeholder="Like LINK" autoComplete="off" maxLength={15} />
    </form>
  );
}

function Wallets({ d, range, setRange }: { d: DeskCrypto; range: Range; setRange: (r: Range) => void }) {
  const [view, setView] = useState<View>("asset");
  const [at, setAt] = useState<number | null>(null);
  const [small, setSmall] = useState(false);
  const t = cryptoTotals(d.holdings);
  const cash = (v: number) => money(v, d.currency);
  const here = at != null && at < d.history.length - 1 ? d.history[at] : undefined; // the last point is now
  const defi = useMemo(() => {
    const groups = new Map<string, Holding[]>();
    for (const h of d.holdings) if (h.kind !== "wallet") groups.set(h.protocol ?? "Other", [...(groups.get(h.protocol ?? "Other") ?? []), h]);
    return [...groups].map(([name, items]) => ({ name, items, net: items.reduce((a, h) => a + h.value, 0) })).sort((a, b) => b.net - a.net);
  }, [d.holdings]);
  const [wallet, setWallet] = useState("");
  const [chain, setChain] = useState("");
  const [sort, setSort] = useState<Sort>("value");
  const matching = d.holdings.filter((h) => (!wallet || h.walletLabel === wallet) && (!chain || h.chain === chain)).sort(SORTS[sort]);
  const shown = small ? matching : matching.filter((h) => Math.abs(h.value) >= 1);
  const hidden = matching.length - shown.length;
  const all = (pick: (h: Holding) => string) => [...new Set(d.holdings.map(pick))].sort();
  const change = d.history.length > 1 ? d.history[d.history.length - 1].v - d.history[0].v : null;

  return (
    <>
      {d.notices.map((n) => <p key={n} className="dk-note">{n}</p>)}
      <div className="dk-beside">
      <div className="dk-beside-first">
      <div>
        <h1 className="dk-label">{here ? `Crypto on ${recorded(here.t)}` : "Crypto"}</h1>
        <div className="dk-figure">{cash(here ? here.v : t.net)}</div>
        <p className="dk-lead"><span className={tone(t.change24h)}>{signed(t.change24h, d.currency)}</span> in the last day{t.change24hPct != null && `, ${percent(t.change24hPct)}`}. {t.assets > 0 ? ((t.deployed / t.assets) * 100).toFixed(0) : 0}% is working in DeFi{t.debt < 0 && `, against ${cash(-t.debt)} of loans`}.</p>
      </div>
      <section aria-label="Value over time">
        <Choice label="Period" value={range} options={RANGES} onPick={(r) => { setRange(r); setAt(null); }} />
        {d.history.length < 2 ? <p className="dk-soft">The line appears after the second record. One is saved every 6 hours.</p> : (
          <Line points={d.history} base={d.history[0].v} currency={d.currency} onPoint={setAt} label="What all your crypto was worth over time">
            <div className="dk-ends dk-soft"><span>{recorded(d.history[0].t)}</span>{change != null && <span className={tone(change)}>{signed(change, d.currency)}</span>}<span>Now</span></div>
            <p className="dk-soft dk-small">Wallets, DeFi and the bot, less loans. Includes money you moved in or out.</p>
          </Line>
        )}
      </section>
      </div>
      <div className="dk-beside-side">
        <section>
          <h2>How it&apos;s spread</h2>
          <Choice label="Group by" value={view} options={[["asset", "Asset"], ["chain", "Network"], ["wallet", "Wallet"], ["type", "Type"]]} onPick={setView} />
          {groupHoldings(d.holdings, view).map((g) => <div key={g.name} className="dk-share"><span>{g.name}</span><span>{g.pct.toFixed(1)}%</span><i><b style={{ width: `${g.pct}%` }} /></i><small className="dk-soft">{cash(g.value)}</small></div>)}
        </section>
        {defi.length > 0 && (
          <section>
            <h2>DeFi</h2>
            <div className="dk-split">{defi.map((g) => (
              <div key={g.name}>
                <div className="dk-item"><b>{g.name}</b><b>{cash(g.net)}</b></div>
                {g.items.map((h) => <div key={h.id} className="dk-pair"><span className="dk-coin"><TokenIcon src={h.iconUrl} symbol={h.symbol} chain={h.chain} /><span>{fmtQty(h.quantity)} {h.symbol}<small className="dk-soft">{KIND_LABEL[h.kind]}, {chainName(h.chain)}, {h.walletLabel}</small></span></span>{h.kind === "reward" && h.value === 0 && h.price ? <span className="dk-soft">{cash(h.quantity * h.price)}, not in total</span> : <span className={h.value < 0 ? "dk-down" : undefined}>{cash(h.value)}</span>}</div>)}
              </div>
            ))}</div>
          </section>
        )}
      </div>
      <div className="dk-beside-rest">
        <section>
          <div className="dk-between"><h2>Every holding</h2><Finder /></div>
          <div className="dk-controls">
            <label className="dk-inline">Wallet<select value={wallet} onChange={(e) => setWallet(e.target.value)}><option value="">All</option>{all((h) => h.walletLabel).map((w) => <option key={w}>{w}</option>)}</select></label>
            <label className="dk-inline">Network<select value={chain} onChange={(e) => setChain(e.target.value)}><option value="">All</option>{all((h) => h.chain).map((c) => <option key={c} value={c}>{chainName(c)}</option>)}</select></label>
            <label className="dk-inline">Sort by<select value={sort} onChange={(e) => setSort(e.target.value as Sort)}><option value="value">Value</option><option value="name">Name</option><option value="move">Last day</option></select></label>
          </div>
          <div className="dk-scroll"><table className="dk-table dk-numbers">
            <thead><tr>{["Holding", "Place", "Amount", "Price", "Last day", "Value", "Share"].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
            <tbody>{shown.map((h) => (
              <tr key={h.id}><th scope="row"><span className="dk-coin"><TokenIcon src={h.iconUrl} symbol={h.symbol} chain={h.chain} /><span><b>{coinHref(h.symbol) ? <Go to={coinHref(h.symbol)!}>{h.symbol}</Go> : h.symbol}</b><small>{h.name}</small></span></span></th><td>{h.walletLabel}<small>{[h.protocol, chainName(h.chain)].filter(Boolean).join(", ")}</small></td><td>{fmtQty(h.quantity)}</td><td>{h.price == null ? "Unknown" : fmtPrice(h.price, d.currency)}</td><td className={tone(h.change24hPct)}>{percent(h.change24hPct)}</td><td className={h.value < 0 ? "dk-down" : undefined}>{cash(h.value)}</td><td>{h.value > 0 && t.assets > 0 ? `${((h.value / t.assets) * 100).toFixed(1)}%` : ""}</td></tr>
            ))}</tbody>
          </table></div>
          {(hidden > 0 || small) && <button type="button" className="dk-link dk-left" onClick={() => setSmall(!small)}>{small ? "Hide tiny holdings" : `Show ${hidden} more worth under 1 ${d.currency}`}</button>}
        </section>
      </div>
      </div>
    </>
  );
}

export default function Crypto() {
  const coin = parseAsset(useQuery().get("a"));
  return coin?.market === "crypto" ? <Coin key={coin.symbol} symbol={coin.symbol} /> : <All />;
}

function All() {
  const [range, setRange] = useState<Range>("1m");
  const crypto = useSteady<DeskCrypto>(`crypto?range=${range}`);
  return <div className="dk-body dk-one"><main className="dk-main"><Show from={crypto} what="your wallets">{(d) => <Wallets d={d} range={range} setRange={setRange} />}</Show></main></div>;
}
