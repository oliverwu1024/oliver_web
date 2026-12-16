"use client";

import TokenIcon from "@/app/portfolio/_components/TokenIcon";
import { nameOf } from "@/lib/desk/names";
import type { DeskAsset, DeskOverview, DeskRow } from "@/lib/desk/types";
import { isStablecoin, NOT_A_DOLLAR } from "@/lib/market/symbols";
import { isChartRange, isInterval, RANGE_INTERVAL } from "@/lib/market/types";
import { chainName, fmtPct, fmtPrice, fmtQty, KIND_LABEL } from "@/lib/portfolio/format";
import Headlines from "../Headlines";
import { peg } from "../peg";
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

const cents = (v: number) => `$${v.toFixed(4)}`;

/** For a stablecoin the question isn't whether it's cheap, but whether it's still worth a dollar. */
function Holding({ symbol }: { symbol: string }) {
  const year = useData<DeskAsset>(assetKey("crypto", symbol, "1y", "1d"));
  const other = NOT_A_DOLLAR[symbol];
  return (
    <section>
      <h2>{other ? "What it follows" : "Is it holding its dollar?"}</h2>
      {other ? <p>{other}</p> : (
        <Show from={year} what="its price history">
          {(a) => {
            const p = peg(a.candles);
            if (!p) return <p className="dk-soft">There isn&apos;t enough price history yet.</p>;
            return (
              <>
                <p className="dk-say">{p.zone}</p>
                <dl className="dk-facts">
                  <div><dt>Away from $1 now</dt><dd>{fmtPct(p.awayPct, true)}</dd></div>
                  <div><dt>Lowest in 30 days</dt><dd>{cents(p.lowMonth)}</dd></div>
                  <div><dt>Lowest in {p.days < 360 ? `${p.days} days` : "a year"}</dt><dd>{cents(p.lowYear)}</dd></div>
                  <div><dt>Days more than 0.5% away</dt><dd>{p.daysOff} of {p.days}</dd></div>
                </dl>
              </>
            );
          }}
        </Show>
      )}
      <p className="dk-soft dk-small">You get a Telegram alert if a stablecoin you hold falls below your limit. <Go to={href({ page: "alerts" })}>Change it</Go></p>
    </section>
  );
}

/** One coin, inside the Crypto page: its chart, what you hold and where, and whether it's a good moment, or still worth its dollar. */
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
  const stable = isStablecoin(symbol);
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
          <div className="dk-figure">{!a ? " " : stable ? cents(a.priceUsd) : fmtPrice(a.priceUsd)}</div>
          {a && !stable && <p className="dk-lead">{priceSentence(a, row?.movePct)}</p>}
        </div>
        <ChartControls range={range} bars={bars} changePct={a?.rangePct} onPick={(r, b) => go(href({ page: "crypto", a: id, range: r, bars: b }), true)} />
        <div className="dk-chart"><Show from={asset} what={`the ${symbol} chart`}>{(x) => <Chart a={stable ? { ...x, dip: null } : x} avgUsd={avgUsd} />}</Show></div>
        {a && <p className="dk-soft dk-small">Prices in US dollars from {a.source}.{!stable && " Gold lines are the suggested buying levels."}</p>}
        {row && (
          <dl className="dk-held">
            <div><dt>You hold</dt><dd>{row.qty == null ? "Several kinds" : fmtQty(row.qty)}</dd></div>
            <div><dt>Worth</dt><dd>{money(row.value, currency)}</dd></div>
            <div><dt>Last day</dt><dd className={tone(row.move)}>{row.move == null ? "Unknown" : signed(row.move, currency)}</dd></div>
            {!stable && <div><dt>Average cost</dt><dd>{avgUsd == null ? "Not logged" : fmtPrice(avgUsd)}</dd></div>}
            {!stable && <div><dt>Profit or loss</dt>{gainPct == null ? <dd>Not logged</dd> : <dd className={tone(gainPct)}>{percent(gainPct)} <small>on logged buys</small></dd>}</div>}
          </dl>
        )}
        {row && <Parts row={row} currency={currency} />}
        <Headlines from={`news?market=crypto&symbol=${encodeURIComponent(symbol)}`} title={`News on ${name}`} />
      </main>
      <aside className="dk-aside" aria-label={`About ${name}`}>{stable ? <Holding symbol={symbol} /> : a && <><Moment a={a} /><Actions a={a} /></>}</aside>
    </div>
  );
}
