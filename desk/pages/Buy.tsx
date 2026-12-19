"use client";

import { useEffect, useRef, useState } from "react";
import type { ConfirmState, ReviewState, StockInfo } from "@/app/portfolio/stocks/order-actions";
import type { DeskAsset, DeskStocks } from "@/lib/desk/types";
import { buttons } from "@/lib/desk/stock-order";
import { RANGE_INTERVAL, type ChartRange, type Interval } from "@/lib/market/types";
import { zonedToUtc, ORDER_TZ } from "@/lib/market/zoned";
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { ORDER_TYPE_LABEL, parseSymbol, type OrderType } from "@/lib/schwab/order";
import { estimate, orderSentence, setAsideLine, type OrderForm } from "../order";
import { go, href, refresh, send, useData, useQuery, useSteady } from "../store";
import Headlines from "../Headlines";
import { Actions, assetKey, Chart, ChartControls, Moment } from "./Asset";
import { Choice, Go, Show, signed, tone, when, whenInNewYork } from "../ui";

const PRICES = [["MARKET", "Market price"], ["LIMIT", "My price or lower"], ["STOP", "Once it rises"], ["STOP_LIMIT", "Once it rises, with a cap"]] as const;
const HELP: Record<OrderType, string> = {
  MARKET: "Buys straight away at the going price.",
  LIMIT: "Waits for the price to drop to yours. Good for buying dips.",
  STOP: "Waits for the price to climb to yours, then buys at the going price.",
  STOP_LIMIT: "Waits for the price to climb to yours, then pays no more than your cap.",
};
const priceText = (v: number) => v.toFixed(v >= 1 ? 2 : 4);
const spoken = (stamp: string) => zonedToUtc(stamp.slice(0, 16), ORDER_TZ);

type Ticket = Extract<ReviewState, { step: "review" }>;

/** The last step. It shows what the server is holding, not what the form says. */
function Confirm({ review, info, onBack, lock }: { review: Ticket; info: StockInfo | null; onBack: (done: boolean) => void; lock: (on: boolean) => void }) {
  const { draft: d, ...t } = review.ticket;
  const [left, setLeft] = useState(90);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ConfirmState | null>(null);
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // On a phone it would open off screen. The braces matter: newer browsers return a promise here, and React would take it for a clean-up.
    void top.current?.scrollIntoView({ block: "center" });
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setLeft(Math.max(0, Math.round((t.expires - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [t.expires]);

  if (result) {
    return (
      <div role="status" className="dk-stack">
        <p className="dk-say">{result.message}</p>
        <Go to={href({ page: "orders" })} className="dk-primary">See your orders</Go>
        <button type="button" className="dk-option" onClick={() => onBack(result.done)}>{result.done ? "Buy something else" : "Go back"}</button>
      </div>
    );
  }
  const later = d.runAt != null;
  const facts: [string, string][] = [
    ["Order", `${ORDER_TYPE_LABEL[d.type]}${d.type === "MARKET" ? "" : d.duration === "GTC" ? ", until cancelled" : ", one day"}`],
    ["Shares", `${later && d.by === "usd" && d.type === "MARKET" ? "about " : ""}${fmtQty(t.shares)}`],
    ["Price now", fmtPrice(t.askUsd)],
    ...(d.stopUsd != null ? [["Has to rise to", fmtPrice(d.stopUsd)] as [string, string]] : []),
    ...(d.limitUsd != null ? [["Most you'll pay", fmtPrice(d.limitUsd)] as [string, string]] : []),
    ...(d.maxPriceUsd != null ? [["Skipped above", fmtPrice(d.maxPriceUsd)] as [string, string]] : []),
    ...(later ? [["Sent", `${whenInNewYork(d.runAt!)}, New York`], ["Your time", when(d.runAt!)]] as [string, string][] : []),
    ["Estimated cost", fmtMoney(t.amountUsd)],
    ...(info?.symbol === d.symbol ? afterBuying(info, t.shares, t.amountUsd) : []),
  ];
  const confirm = async () => {
    setSending(true);
    lock(true);
    const r = await send<ConfirmState>("orders", { do: "confirm", id: t.id });
    // No answer isn't the same as no order, so never invite a second try.
    setResult("done" in r ? r : { done: true, ok: false, message: "The connection dropped, so this order may or may not have been sent. Check your orders here and at Schwab before trying again." });
    lock(false);
    refresh("stocks", "overview");
  };
  return (
    <div className="dk-stack">
      <h2 ref={top}>{later ? "Check it, then schedule it" : "Check it, then buy"}</h2>
      <p className="dk-say">{d.symbol}, about {fmtMoney(t.amountUsd)}</p>
      <dl className="dk-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {review.notes.map((n) => <p key={n} className="dk-warn">{n}</p>)}
      {later && <p className="dk-soft">{d.type === "MARKET" && d.maxPriceUsd == null ? "It buys at whatever the price is then. " : ""}You&apos;ll get a Telegram message when it runs, and you can cancel it until then.</p>}
      <button type="button" className="dk-primary" disabled={sending || left === 0} onClick={() => void confirm()}>
        {sending ? "Sending…" : `${later ? "Schedule" : "Buy"} ${d.symbol} for about ${fmtMoney(t.amountUsd)}`}
      </button>
      <button type="button" className="dk-option" disabled={sending} onClick={() => onBack(false)}>Change something</button>
      <p className="dk-soft dk-small">{left > 0 ? `This check is good for ${left} more seconds.` : "This check has run out. Go back and review it again."}</p>
    </div>
  );
}

function Form({ s, f, set, price, onReview, lock }: { s: DeskStocks; f: OrderForm; set: (p: Partial<OrderForm>) => void; price: number; onReview: (r: Ticket) => void; lock: (on: boolean) => void }) {
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");
  const b = s.buying;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const runAt = f.when === "later" ? spoken(f.runAt) : null;
  const most = Math.floor(Math.min(b.freeUsd, b.limitUsd, b.leftTodayUsd) * 100) / 100;
  const cost = estimate(f, price).cost;
  const over = cost > b.limitUsd ? `That's over your limit of ${fmtMoney(b.limitUsd)} per order.` : "";

  const review = async () => {
    setChecking(true);
    lock(true);
    setProblem("");
    const r = await send<ReviewState & { ok: boolean }>("orders", { do: "review", order: f });
    setChecking(false);
    lock(false);
    if ("step" in r && r.step === "review") onReview(r);
    else setProblem(r.message ?? "That didn't work. Try again.");
  };

  return (
    <form className="dk-stack" onSubmit={(e) => { e.preventDefault(); void review(); }}>
      <p className="dk-say" aria-live="polite">{orderSentence(f, price, runAt)}</p>

      {/* Frozen while Schwab checks it, so the answer is always for what is on screen. */}
      <fieldset disabled={checking} className="dk-stack">
      <fieldset>
        <legend>How much</legend>
        <Choice label="Dollars or shares" value={f.by} options={[["usd", "Dollars"], ["shares", "Shares"]]} onPick={(by) => by !== f.by && set({ by, size: "" })} />
        <div className="dk-choice">
          {(f.by === "usd" ? ["25", "50", "100", "250"] : ["0.1", "0.5", "1", "5"]).map((v) => (
            <button key={v} type="button" className="dk-option" aria-pressed={f.size === v} onClick={() => set({ size: v })}>{f.by === "usd" ? `$${v}` : v}</button>
          ))}
          {f.by === "usd" && most >= 1 && <button type="button" className="dk-option" aria-pressed={f.size === most.toFixed(2)} onClick={() => set({ size: most.toFixed(2) })}>Most you can, {fmtMoney(most)}</button>}
        </div>
        <label>{f.by === "usd" ? "Amount in US dollars" : "Number of shares"}<input inputMode="decimal" required value={f.size} onChange={(e) => set({ size: e.target.value })} /></label>
        {over && <p className="dk-down">{over}</p>}
        {f.by === "usd" && (b.scheduledUsd ?? 0) > 0 && <p className="dk-soft dk-small">{setAsideLine(b.scheduledUsd!, s.scheduled.length)}</p>}
      </fieldset>

      <fieldset>
        <legend>At what price</legend>
        <Choice label="Price" value={f.type} options={PRICES} onPick={(type) => set({ type })} />
        <p className="dk-soft">{HELP[f.type]}</p>
        {(f.type === "STOP" || f.type === "STOP_LIMIT") && <label>Price it has to rise to<input inputMode="decimal" required value={f.stop} onChange={(e) => set({ stop: e.target.value })} /></label>}
        {(f.type === "LIMIT" || f.type === "STOP_LIMIT") && <label>Most you&apos;d pay for each share<input inputMode="decimal" required value={f.limit} onChange={(e) => set({ limit: e.target.value })} /></label>}
        {f.type !== "MARKET" && <Choice label="How long it waits" value={f.duration} options={[["GTC", "Until I cancel"], ["DAY", "One day"]]} onPick={(duration) => set({ duration })} />}
      </fieldset>

      <fieldset>
        <legend>When</legend>
        <p className="dk-soft dk-small">It&apos;s {whenInNewYork(now)} in New York. US stocks now trade 23 hours a day, but orders from here only go through in the regular hours, 9:30 am to 4 pm New York time, Monday to Friday.</p>
        <Choice label="When" value={f.when} options={[["now", "Now"], ["later", "Pick a time"]]} onPick={(w) => set({ when: w })} />
        {f.when === "now" ? (
          <p className="dk-soft">{b.marketOpen ? "The US market is open." : f.type === "MARKET" ? "The US market is closed, so pick a time for this one." : "The US market is closed. Schwab holds the order until it opens."}</p>
        ) : (
          <>
            {b.times.map((t) => (
              <button key={t.t} type="button" className="dk-option dk-wide" aria-pressed={f.runAt === t.stamp} onClick={() => set({ runAt: t.stamp })}><span>{t.label}</span><span className="dk-soft">{whenInNewYork(t.t)}</span></button>
            ))}
            <label>New York time<input type="datetime-local" required value={f.runAt} onChange={(e) => set({ runAt: e.target.value })} /></label>
            {f.type === "MARKET" && <label>Skip it if the price is above (optional)<input inputMode="decimal" value={f.maxPrice} placeholder="Buys at any price" onChange={(e) => set({ maxPrice: e.target.value })} /></label>}
          </>
        )}
      </fieldset>

      <label>Why are you buying? Goes in your journal (optional)<input maxLength={1000} value={f.reason} onChange={(e) => set({ reason: e.target.value })} /></label>
      </fieldset>
      {problem && <p role="alert" className="dk-warn">{problem}</p>}
      <button className="dk-primary" disabled={checking || !b.enabled || !f.symbol}>{checking ? "Checking with Schwab…" : "Review order"}</button>
      <p className="dk-soft dk-small">
        {b.enabled ? "Nothing is bought until you confirm on the next step." : "Buying is switched off here, but you can look around."} You have {fmtMoney(b.freeUsd)} at Schwab, and {fmtMoney(b.leftTodayUsd)} left of today&apos;s limit.
      </p>
    </form>
  );
}

/** What the order would change, from what was owned when it was reviewed. */
export function afterBuying(info: StockInfo, shares: number, cost: number): [string, string][] {
  const had = info.held?.shares ?? 0;
  const avg = info.held?.avgUsd ?? null;
  const newAvg = had > 0 && avg == null ? null : (had * (avg ?? 0) + cost) / (had + shares);
  const part = info.portfolioUsd > 0 ? (((info.held?.valueUsd ?? 0) + cost) / info.portfolioUsd) * 100 : null;
  return [
    ["Shares after", fmtQty(had + shares)],
    ["Average cost after", newAvg == null ? "Unknown" : fmtPrice(newAvg)],
    ["Share of portfolio after", `${part == null ? "Unknown" : `${part.toFixed(1)}%`}${info.targetPct == null ? "" : `, target ${info.targetPct}%`}`],
  ];
}

function Owned({ info }: { info: StockInfo }) {
  const h = info.held;
  if (!h) return <p className="dk-soft">You don&apos;t own {info.symbol} yet.</p>;
  const gain = h.avgUsd == null ? null : h.valueUsd - h.avgUsd * h.shares;
  return (
    <dl className="dk-held">
      <div><dt>You hold</dt><dd>{fmtQty(h.shares)}</dd></div>
      <div><dt>Worth</dt><dd>{fmtMoney(h.valueUsd)}</dd></div>
      <div><dt>Average cost</dt><dd>{h.avgUsd == null ? "Unknown" : fmtPrice(h.avgUsd)}</dd></div>
      <div><dt>Profit or loss</dt><dd className={tone(gain)}>{gain == null ? "Unknown" : signed(gain, "USD")}</dd></div>
      <div><dt>Share of portfolio</dt><dd>{info.portfolioUsd > 0 ? `${((h.valueUsd / info.portfolioUsd) * 100).toFixed(1)}%` : "Unknown"} <small className="dk-soft">{info.targetPct == null ? "no target" : `target ${info.targetPct}%`}</small></dd></div>
    </dl>
  );
}

export default function Buy() {
  const q = useQuery();
  const asked = parseSymbol(q.get("symbol") ?? "");
  const stocks = useData<DeskStocks>("stocks");
  const s = stocks.data;
  const largest = s?.positions.find((p) => p.chartable)?.symbol;
  const symbol = asked ?? "";
  // Settle on a stock once and keep it in the address. Following the largest holding could switch stocks under a half-filled form.
  useEffect(() => {
    if (!asked && largest) go(href({ page: "buy", symbol: largest }), true);
  }, [asked, largest]);
  const info = useData<StockInfo | { error: string }>(symbol ? `orders?symbol=${encodeURIComponent(symbol)}` : null);
  const [view, setView] = useState<{ range: ChartRange; bars: Interval }>({ range: "6m", bars: RANGE_INTERVAL["6m"] });
  const latest = useSteady<DeskAsset>(symbol ? assetKey("stock", symbol, view.range, view.bars) : "");
  // The old chart stays up while a new period loads, but never another stock's: its price would be used in the order.
  const asset = { ...latest, data: latest.data?.symbol === symbol ? latest.data : undefined };
  const known = info.data && !("error" in info.data) ? info.data : null;
  const price = asset.data?.priceUsd ?? known?.priceUsd ?? 0;

  const amount = q.get("amount") ?? "";
  const [form, setForm] = useState<Omit<OrderForm, "symbol" | "when" | "runAt"> & { when?: OrderForm["when"]; runAt?: string }>({
    type: "MARKET", by: "usd", size: /^\d+(\.\d{1,2})?$/.test(amount) ? amount : "50", limit: "", stop: "", duration: "GTC", maxPrice: "", reason: "",
  });
  const [review, setReview] = useState<Ticket | null>(null);
  const [typed, setTyped] = useState("");
  // True while Schwab is checking or receiving an order. Nothing on the page can change until it answers.
  const [locked, lock] = useState(false);
  const [filledFor, setFilledFor] = useState(symbol);
  if (symbol !== filledFor) {
    setFilledFor(symbol);
    setForm((x) => ({ ...x, limit: "", stop: "", maxPrice: "" })); // prices for one stock mean nothing for another
  }
  const f: OrderForm = {
    ...form, symbol,
    // While the market is closed, a market order can only be sent later.
    when: form.when ?? (s?.buying.marketOpen || form.type !== "MARKET" ? "now" : "later"),
    runAt: form.runAt ?? s?.buying.times[0]?.stamp ?? "",
  };
  const set = (p: Partial<OrderForm>) => {
    if (locked) return;
    setForm((x) => ({ ...x, ...p }));
    setReview(null);
  };
  const show = (next: string) => {
    const t = parseSymbol(next);
    if (!t || t === symbol || locked) return;
    setReview(null);
    go(href({ page: "buy", symbol: t }), true);
  };

  const field = f.type === "STOP" ? "stop" : f.type === "MARKET" ? null : "limit";
  const shown = review && (locked || review.ticket.draft.symbol === symbol) ? review : null;
  const pick = field && !shown ? { price: Number(f[field]) || null, label: "Your price", onPick: (p: number) => set({ [field]: priceText(p) }) } : undefined;
  const names = [...new Set([...(s ? buttons(s.positions, s.order, (x) => !!parseSymbol(x)) : []), ...(symbol ? [symbol] : [])])];

  return (
    <div className="dk-body dk-two">
      <main className="dk-main">
        <Show from={stocks} what="your Schwab account">
          {(x) => x.status === "ok" ? null : <p className="dk-note">You need to be signed in to Schwab to buy. <Go to={href({ page: "orders" })}>Sign in</Go></p>}
        </Show>
        <form className="dk-pick" onSubmit={(e) => { e.preventDefault(); show(typed); setTyped(""); }}>
          {names.map((n) => <button key={n} type="button" disabled={locked} className="dk-option" aria-pressed={n === symbol} onClick={() => show(n)}>{n}</button>)}
          <input disabled={locked} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Another ticker" aria-label="Another ticker" maxLength={8} autoComplete="off" />
          {typed && <button className="dk-option">Look up</button>}
        </form>
        {!symbol ? s && <p className="dk-lead">Type a US stock or ETF ticker to start, like VOO.</p> : (
          <>
            <div className="dk-title">
              <h1>{known && known.name !== symbol ? known.name : symbol}</h1>
              <span>{price ? fmtPrice(price) : ""}</span>
              {known?.changePct != null && <small className={tone(known.changePct)}>{fmtPct(known.changePct, true)} today</small>}
            </div>
            <ChartControls {...view} changePct={asset.data?.rangePct} onPick={(range, bars) => setView({ range, bars: bars ?? RANGE_INTERVAL[range] })} />
            <div className="dk-chart"><Show from={asset} what={`the ${symbol} chart`}>{(a) => <Chart a={a} avgUsd={known?.held?.avgUsd ?? null} pick={pick} />}</Show></div>
            <p className="dk-soft">{pick ? "Click the chart to set your price. Gold lines are the suggested buying levels." : "Gold lines are the suggested buying levels."}</p>
            {field === "limit" && !shown && !!asset.data?.dip?.levels.length && (
              <div className="dk-choice">{asset.data.dip.levels.map((l) => <button key={l.priceUsd} type="button" className="dk-option" onClick={() => set({ limit: priceText(l.priceUsd) })}>Use {fmtPrice(l.priceUsd)} <span className="dk-soft">&nbsp;{fmtPct(l.awayPct, true)}</span></button>)}</div>
            )}
            {info.data && "error" in info.data ? <p className="dk-note">{info.data.error}</p> : known && <Owned info={known} />}
          </>
        )}
      </main>
      {symbol && (
        <div className="dk-main dk-later">
          <div className="dk-split">
            {asset.data && <div className="dk-stack"><Moment a={asset.data} /><Actions a={asset.data} /></div>}
            <Headlines from={`news?market=stock&symbol=${encodeURIComponent(symbol)}`} title={`News on ${symbol}`} />
          </div>
        </div>
      )}
      <aside className="dk-aside dk-order" aria-label="Your order">
        {shown ? <Confirm key={shown.ticket.id} review={shown} info={known} lock={lock} onBack={(done) => { setReview(null); if (done) set({ size: "", reason: "" }); }} />
          : s && <Form lock={lock} s={s} f={f} set={set} price={price} onReview={setReview} />}
      </aside>
    </div>
  );
}
