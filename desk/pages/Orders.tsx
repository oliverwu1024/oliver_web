"use client";

import { useState } from "react";
import type { PositionRow } from "@/app/portfolio/stocks/PositionsTable";
import { arrange, type StockOrder } from "@/lib/desk/stock-order";
import type { DeskStocks, DeskStocksHistory } from "@/lib/desk/types";
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { ORDER_TYPE_LABEL, type OrderStatus } from "@/lib/schwab/order";
import { inDemo } from "../demo/mode";
import Gap from "../Gap";
import { assetHref, href, refresh, send, useData, useQuery, type Answer } from "../store";
import { Ask, Go, money, Show, signed, tone, when, whenInNewYork } from "../ui";

const STATUS: Record<OrderStatus, string> = {
  submitting: "Sending", unknown: "Unconfirmed, check Schwab", working: "Waiting to fill", filled: "Bought", rejected: "Refused", canceled: "Cancelled", "not-placed": "Not placed",
};

const CONNECT = "/api/schwab/connect?from=desk";

const after = (r: Answer) => {
  refresh("stocks", "overview");
  return r;
};

function SignIn({ s }: { s: DeskStocks }) {
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const why = {
    off: "Schwab isn't set up on this site yet.",
    disconnected: "You sign in on Schwab's own site. This page never sees your password, and each sign-in lasts 7 days.",
    expired: "Schwab sign-ins last 7 days, and yours has run out.",
    error: "Schwab isn't responding. This usually clears up by itself. If it doesn't, sign in again.",
    ok: "",
  }[s.status];
  return (
    <section className="dk-note">
      <h2>{s.status === "error" ? "Schwab isn't responding" : "Sign in to Schwab"}</h2>
      <p>{why}{s.account && s.updatedAt && ` These are your positions from ${when(s.updatedAt)}.`}</p>
      {s.status !== "off" && (
        <>
          <a className="dk-primary" href={CONNECT} {...(s.pasteToFinish ? { target: "_blank", rel: "noreferrer" } : {})}>Sign in at Schwab</a>
          {s.pasteToFinish && (
            <form className="dk-stack" onSubmit={async (e) => {
              e.preventDefault();
              setNote("Connecting…");
              setNote(after(await send("act/schwab-finish", { url })).message ?? "");
            }}>
              <label>Afterwards your browser shows a page that won&apos;t load. Copy its whole address and paste it here straight away.<input required autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://127.0.0.1/?code=…" /></label>
              <button className="dk-option">Finish</button>
              <p role="status">{note}</p>
            </form>
          )}
        </>
      )}
    </section>
  );
}

const CHART_KEY = "dk-stocks-chart";

/** Closed unless it was left open on this device. */
function useChartOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(CHART_KEY) === "open";
    } catch {
      return false;
    }
  });
  const show = (next: boolean) => {
    setOpen(next);
    try {
      if (next) localStorage.setItem(CHART_KEY, "open");
      else localStorage.removeItem(CHART_KEY);
    } catch { /* private browsing: it just won't be remembered */ }
  };
  return [open, show];
}

const nyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(Date.now());

/** Loaded only once the chart is opened. */
function ValueAgainstCost() {
  const history = useData<DeskStocksHistory>("stocks-history");
  return (
    <Show from={history} what="the chart">
      {(h) => {
        const today = nyToday();
        return <Gap currency={h.currency} all={h.points.map((p) => ({
          // Days sit at noon UTC on their date. Today's point is right now.
          t: p.date === today ? Date.now() : Date.parse(`${p.date}T12:00:00Z`),
          value: p.value * h.perUsd, cost: p.cost * h.perUsd,
        }))} />;
      }}
    </Show>
  );
}

function Account({ s }: { s: DeskStocks }) {
  const [chart, showChart] = useChartOpen();
  const a = s.account!;
  const value = a.totalUsd - a.cashUsd;
  const moved = a.startUsd == null ? null : a.totalUsd - a.startUsd;
  const day = s.positions.reduce<number | null>((n, p) => (n == null || p.dayChange == null ? null : n + p.dayChange), 0);
  const costed = s.positions.filter((p) => p.cost != null);
  const cost = costed.reduce((n, p) => n + p.cost!, 0);
  const gain = costed.reduce((n, p) => n + p.value, 0) - cost;
  const cash = (v: number) => money(v * s.perUsd, s.currency);
  const change = (v: number) => signed(v * s.perUsd, s.currency);
  const pct = (part: number, of: number) => (of > 0 ? fmtPct((part / of) * 100, true) : "");
  return (
    <>
      <div>
        <h1 className="dk-label">Schwab account</h1>
        <div className="dk-gapline">
          <div className="dk-figure">{cash(a.totalUsd)}</div>
          <button type="button" className="dk-option" aria-expanded={chart} aria-controls="dk-stockchart" onClick={() => showChart(!chart)}>{chart ? "Hide chart" : "Show chart"}</button>
        </div>
        <p className="dk-soft">{s.updatedAt && `Loaded ${when(s.updatedAt)}`}</p>
      </div>
      {chart && <div id="dk-stockchart" className="dk-stockchart"><ValueAgainstCost /></div>}
      <dl className="dk-held">
        {moved != null && <div><dt>Account day change</dt><dd className={tone(moved)}>{change(moved)} <small>{pct(moved, a.startUsd!)}</small></dd><dd className="dk-since">Schwab&apos;s count: cash, payouts and deposits included</dd></div>}
        <div><dt>Portfolio day change</dt><dd className={tone(day)}>{day == null ? "Unknown" : change(day)} <small>{day != null && pct(day, value - day)}</small></dd><dd className="dk-since">4pm last trading day to now</dd></div>
        <div><dt>Portfolio market value</dt><dd>{cash(value)}</dd></div>
        <div><dt>Portfolio gain/loss</dt><dd className={tone(gain)}>{change(gain)} <small>{pct(gain, cost)}</small></dd></div>
        <div><dt>Portfolio cost</dt><dd>{cash(cost)}</dd></div>
        <div><dt>Idle cash</dt><dd>{cash(a.cashUsd)}</dd></div>
      </dl>
    </>
  );
}

type Key = "symbol" | "qty" | "price" | "priceChange" | "value" | "dayChange" | "cost" | "gain";
const COLUMNS: [Key, string][] = [["symbol", "Stock"], ["qty", "Shares"], ["price", "Price"], ["priceChange", "Price change"], ["value", "Value"], ["dayChange", "Day change"], ["cost", "Cost"], ["gain", "Gain or loss"]];

/** The owner types or pastes the order they want. */
function ChangeOrder({ order, close }: { order: StockOrder; close: () => void }) {
  const [companies, setCompanies] = useState(order.companies.join("\n"));
  const [etfs, setEtfs] = useState(order.etfs.join("\n"));
  const [note, setNote] = useState("");
  return (
    <form className="dk-stack" onSubmit={async (e) => {
      e.preventDefault();
      setNote("Saving…");
      const r = after(await send("act/arrange", { companies, etfs }));
      if (r.ok) close();
      else setNote(r.message ?? "That didn't save.");
    }}>
      <p className="dk-soft">One ticker per line, in the order you want. Anything you leave out goes at the end of its list, largest first.</p>
      <div className="dk-lists">
        <label>Stocks<textarea rows={10} value={companies} onChange={(e) => setCompanies(e.target.value)} autoComplete="off" spellCheck={false} /></label>
        <label>ETFs<textarea rows={10} value={etfs} onChange={(e) => setEtfs(e.target.value)} autoComplete="off" spellCheck={false} /></label>
      </div>
      <div className="dk-choice"><button className="dk-option">Save order</button><button type="button" className="dk-option" onClick={close}>Cancel</button></div>
      <p role="status">{note}</p>
    </form>
  );
}

function Positions({ rows, order, currency, perUsd }: { rows: PositionRow[]; order: StockOrder; currency: string; perUsd: number }) {
  // Null is the owner's own order. A third click on a column goes back to it.
  const [sort, setSort] = useState<{ key: Key; up: boolean } | null>(null);
  const [changing, setChanging] = useState(false);
  const { companies, etfs } = arrange(rows, order);
  const sorted = (part: PositionRow[]) => !sort ? part : [...part].sort((a, b) => {
    const x = a[sort.key];
    const y = b[sort.key];
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; // unknowns last either way
    const c = typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y);
    return sort.up ? c : -c;
  });
  const change = (v: number | null, p: number | null, rate = perUsd, ccy = currency) => <td className={tone(v)}>{v == null ? "Unknown" : signed(v * rate, ccy)}{p != null && <small>{fmtPct(p, true)}</small>}</td>;
  const click = (key: Key) => {
    const first = key === "symbol";
    setSort(sort?.key !== key ? { key, up: first } : sort.up === first ? { key, up: !first } : null);
  };
  const groups = ([["Stocks", companies], ["ETFs", etfs]] as const).filter(([, part]) => part.length > 0);
  return (
    <section>
      <div className="dk-between"><h2>Positions</h2>{!changing && <button type="button" className="dk-link" onClick={() => setChanging(true)}>Change order</button>}</div>
      {changing && <ChangeOrder order={order} close={() => setChanging(false)} />}
      <div className="dk-scroll">
        <table className="dk-table dk-numbers">
          <thead><tr>{COLUMNS.map(([key, label]) => (
            <th key={key} scope="col" aria-sort={sort?.key !== key ? "none" : sort.up ? "ascending" : "descending"}>
              <button type="button" className="dk-sort" onClick={() => click(key)}>{label}</button>
            </th>
          ))}</tr></thead>
          {groups.map(([title, part]) => (
          <tbody key={title}>
            <tr className="dk-group"><th scope="rowgroup" colSpan={COLUMNS.length}>{title} <span className="dk-soft">{money(part.reduce((n, r) => n + r.value, 0) * perUsd, currency)}</span></th></tr>
            {sorted(part).map((r) => (
            <tr key={r.symbol}>
              <th scope="row">{r.chartable ? <Go to={assetHref(`stock:${r.symbol}`)}>{r.symbol}</Go> : r.symbol}<small>{r.name}</small></th>
              <td>{fmtQty(r.qty)}</td>
              <td title={r.lastUsd == null ? undefined : `Last trade ${fmtPrice(r.lastUsd)}${r.regularUsd != null ? `, regular hours ${fmtPrice(r.regularUsd)}` : ""}`}>{r.price == null ? "Unknown" : fmtPrice(r.price)}{r.lastAt != null && <small>{when(r.lastAt)}</small>}</td>
              {change(r.priceChange, r.priceChangePct, 1, "USD")}
              <td>{money(r.value * perUsd, currency)}</td>
              {change(r.dayChange, r.dayChangePct)}
              <td>{r.cost == null ? "Unknown" : money(r.cost * perUsd, currency)}</td>
              {change(r.gain, r.gainPct)}
            </tr>
            ))}
          </tbody>
          ))}
        </table>
      </div>
      <p className="dk-soft dk-small">Share prices are in US dollars. They can include trading before and after hours, so they may differ from Schwab&apos;s site while the market is closed.</p>
    </section>
  );
}

function Lists({ s }: { s: DeskStocks }) {
  const cancel = (what: "cancel" | "cancel-scheduled", id: string) => async () => after(await send("orders", { do: what, id }));
  return (
    <>
      <section>
        <h2>Scheduled</h2>
        {s.scheduled.length === 0 ? <p className="dk-soft">Nothing is scheduled.</p> : s.scheduled.map(({ id, draft: d }) => (
          <div key={id} className="dk-item">
            <div>
              <b>{d.by === "usd" ? `${fmtMoney(d.size)} of ${d.symbol}` : `${fmtQty(d.size)} ${d.symbol}`}</b>
              <div>{ORDER_TYPE_LABEL[d.type]}{d.limitUsd != null && ` at ${fmtPrice(d.limitUsd)}`}{d.maxPriceUsd != null && `, skipped above ${fmtPrice(d.maxPriceUsd)}`}</div>
              <div className="dk-soft">{whenInNewYork(d.runAt)}, New York time</div>
            </div>
            <Ask what={`Cancel the ${d.symbol} order`} label="Cancel" yes="Yes, cancel it" run={cancel("cancel-scheduled", id)} />
          </div>
        ))}
      </section>
      <section>
        <h2>Orders placed here</h2>
        {s.orders.length === 0 ? <p className="dk-soft">No orders yet.</p> : s.orders.map((o) => (
          <div key={o.id} className="dk-item">
            <div>
              <b>{fmtQty(o.filledShares || o.shares)} {o.symbol} at {fmtPrice(o.fillPriceUsd ?? o.estPriceUsd)}</b>
              <div className={o.status === "filled" ? "dk-up" : o.status === "working" || o.status === "submitting" ? undefined : "dk-down"}>{STATUS[o.status]}</div>
              <div className="dk-soft">{ORDER_TYPE_LABEL[o.type ?? "MARKET"]}{o.duration === "GTC" && ", until cancelled"}, {when(o.placedAt)}</div>
              {o.message && o.status !== "filled" && <div className="dk-soft">{o.message}</div>}
            </div>
            {o.status === "working" && o.schwabId && <Ask what={`Cancel the ${o.symbol} order`} label="Cancel" yes="Yes, cancel it" run={cancel("cancel", o.id)} />}
          </div>
        ))}
      </section>
    </>
  );
}

export default function Orders() {
  const stocks = useData<DeskStocks>("stocks", 60_000);
  const failed = useQuery().get("connect") === "failed";
  return (
    <div className="dk-body dk-two">
      <main className="dk-main">
        {failed && stocks.data?.status !== "ok" && <p role="alert" className="dk-note">The Schwab sign-in didn&apos;t finish. Try it again.</p>}
        <Show from={stocks} what="your Schwab account">
          {(s) => (
            <>
              {s.status !== "ok" && <SignIn s={s} />}
              {s.account && <Account s={s} />}
              {s.positions.length > 0 && <Positions rows={s.positions} order={s.order} currency={s.currency} perUsd={s.perUsd} />}
              {(s.status === "ok" || s.account) && (
                <div className="dk-item">
                  <div className="dk-soft">{s.status === "ok" && !inDemo() && <>{s.signInExpires && `Signed in until ${when(s.signInExpires)}. `}<a href={CONNECT}>Renew now</a></>}</div>
                  <Ask what="Disconnect Schwab" label="Disconnect" yes="Yes, disconnect" run={async () => after(await send("act/schwab-disconnect"))} />
                </div>
              )}
            </>
          )}
        </Show>
      </main>
      <aside className="dk-aside" aria-label="Orders">
        <Go to={href({ page: "buy" })} className="dk-primary">Buy stocks</Go>
        {stocks.data && <Lists s={stocks.data} />}
      </aside>
    </div>
  );
}
