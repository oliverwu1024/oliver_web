"use client";

import TokenIcon from "@/app/portfolio/_components/TokenIcon";
import { nameOf } from "@/lib/desk/names";
import type { DeskAsset, DeskOverview, DeskRow } from "@/lib/desk/types";
import { isChartRange, isInterval, RANGE_INTERVAL } from "@/lib/market/types";
import { chainName, fmtPrice, fmtQty, KIND_LABEL } from "@/lib/portfolio/format";
import Headlines from "../Headlines";
import { go, href, useData, useQuery, useSteady } from "../store";
import { Go, money, percent, Show, signed, tone } from "../ui";
import { Actions, assetKey, Chart, ChartControls, Moment, priceSentence } from "./Asset";

function Parts({ row, currency }: { row: DeskRow; currency: string }) {
  if (!row.parts?.length) return null;
  return (
    <section>
      <h2>Where it is</h2>
      <div className="dk-scroll">
        <table className="dk-table">
          <thead><tr><th scope="col">Holding</th><th scope="col">Place</th><th scope="col">Amount</th><th scope="col">Value</th></tr></thead>
          <tbody>
            {row.parts.map((p, i) => (
              <tr key={i}>
                <th scope="row">{p.symbol}{p.kind !== "wallet" && <span className="dk-soft"> {KIND_LABEL[p.kind]?.toLowerCase()}</span>}</th>
                <td>{[p.wallet, p.protocol ?? (p.chain && chainName(p.chain))].filter(Boolean).join(", ")}</td>
                <td>{row.kind === "bot" ? "" : fmtQty(p.qty)}</td>
                <td>{money(p.value, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** One coin, inside the Crypto page: its chart, what you hold and where, and whether it's a good moment. */
export default function Coin({ symbol }: { symbol: string }) {
  const q = useQuery();
  const asked = q.get("range");
  const range = isChartRange(asked) ? asked : "3m";
  const askedBars = q.get("bars");
  const bars = isInterval(askedBars) ? askedBars : RANGE_INTERVAL[range];
  const id = `crypto:${symbol}`;
  const overview = useData<DeskOverview>("overview");
  const row = overview.data?.rows.find((r) => r.id === id);
  const currency = overview.data?.currency ?? "USD";
  const asset = useSteady<DeskAsset>(assetKey("crypto", symbol, range, bars));
  const a = asset.data;
  const name = nameOf("crypto", symbol, row?.name ?? symbol);
  // The journal is the only record of what was paid for a coin.
  const avgUsd = a?.journal?.avgUsd || null;
  const gainPct = a && avgUsd ? (a.priceUsd / avgUsd - 1) * 100 : null;

  return (
    <div className="dk-body dk-two">
      <main className="dk-main">
        <Go to={href({ page: "crypto" })} className="dk-back">Back to all crypto</Go>
        <div>
          <h1 className="dk-label dk-coin">{row?.iconUrl && <TokenIcon src={row.iconUrl} symbol={symbol} />}{name !== symbol ? `${name}, ${symbol}` : symbol}</h1>
          <div className="dk-figure">{a ? fmtPrice(a.priceUsd) : " "}</div>
          {a && <p className="dk-lead">{priceSentence(a, row?.movePct)}</p>}
        </div>
        <ChartControls range={range} bars={bars} changePct={a?.rangePct} onPick={(r, b) => go(href({ page: "crypto", a: id, range: r, bars: b }), true)} />
        <div className="dk-chart"><Show from={asset} what={`the ${symbol} chart`}>{(x) => <Chart a={x} avgUsd={avgUsd} />}</Show></div>
        {a && <p className="dk-soft dk-small">Prices in US dollars from {a.source}. Gold lines are the suggested buying levels.</p>}
        {row && (
          <dl className="dk-held">
            <div><dt>You hold</dt><dd>{row.qty == null ? "Several kinds" : fmtQty(row.qty)}</dd></div>
            <div><dt>Worth</dt><dd>{money(row.value, currency)}</dd></div>
            <div><dt>Last day</dt><dd className={tone(row.move)}>{row.move == null ? "Unknown" : signed(row.move, currency)}</dd></div>
            <div><dt>Average cost</dt><dd>{avgUsd == null ? "Not logged" : fmtPrice(avgUsd)}</dd></div>
            <div><dt>Profit or loss</dt>{gainPct == null ? <dd>Not logged</dd> : <dd className={tone(gainPct)}>{percent(gainPct)} <small>on logged buys</small></dd>}</div>
          </dl>
        )}
        {row && <Parts row={row} currency={currency} />}
        <Headlines from={`news?market=crypto&symbol=${encodeURIComponent(symbol)}`} title={`News on ${name}`} />
      </main>
      <aside className="dk-aside" aria-label={`About ${name}`}>{a && <><Moment a={a} /><Actions a={a} /></>}</aside>
    </div>
  );
}
