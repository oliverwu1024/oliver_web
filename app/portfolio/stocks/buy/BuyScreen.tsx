"use client";

import Link from "next/link";
import { useActionState, useCallback, useEffect, useRef, useState, useTransition } from "react";
import { FLAG_TEXT, LABEL_TEXT } from "@/lib/analysis/radar";
import { fmtMoney, fmtPct, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { ORDER_TYPE_LABEL, ORDER_TYPES, sharesFor, type OrderType } from "@/lib/schwab/order";
import { confirmBuy, lookupStock, reviewBuy, type ConfirmState, type ReviewState, type StockInfo } from "../order-actions";

const card = "p-6 rounded-2xl bg-surface border border-foreground/5";
const heading = "text-sm font-mono text-muted uppercase tracking-wider";
const input = "w-full px-3 py-2 text-sm rounded-lg bg-surface-2/60 border border-foreground/10 focus:border-accent focus:outline-none tabular-nums";
const chip = "px-3 py-1.5 text-xs rounded-full border transition-colors";
const chipOff = "border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30";
const chipOn = "border-accent bg-accent/15 text-accent";
const btn = "px-5 py-2.5 text-sm rounded-lg disabled:opacity-50";

const TYPE_HELP: Record<OrderType, string> = {
  MARKET: "Buys at the market price when it is sent.",
  LIMIT: "Waits until the price is at or below yours. Good for buying dips.",
  STOP: "Waits until the price rises to yours, then buys at the market price.",
  STOP_LIMIT: "Waits until the price rises to your stop, then buys only up to your limit.",
};

const niceTime = (stamp: string) =>
  new Date(`${stamp}:00Z`).toLocaleString("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 p-1 rounded-xl bg-surface-2/60 w-fit">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          onClick={() => onChange(v)}
          className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${v === value ? "bg-accent text-white" : "text-muted hover:text-foreground"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Spark({ closes }: { closes: number[] }) {
  if (closes.length < 2) return null;
  const min = Math.min(...closes);
  const span = Math.max(...closes) - min || 1;
  const points = closes.map((c, i) => `${((i / (closes.length - 1)) * 100).toFixed(2)},${(38 - ((c - min) / span) * 36).toFixed(2)}`).join(" ");
  const up = closes[closes.length - 1] >= closes[0];
  return (
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Price over the last 6 months" className="w-full h-24 mt-4">
      <polyline points={points} fill="none" stroke={up ? "var(--gain)" : "var(--loss)"} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="space-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4">
          <dt className="text-muted">{k}</dt>
          <dd className="text-right tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Review({ state, onBack }: { state: Extract<ReviewState, { step: "review" }>; onBack: () => void }) {
  const { draft: d, ...t } = state.ticket;
  const [left, setLeft] = useState(90);
  const [result, setResult] = useState<ConfirmState | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    const timer = setInterval(() => setLeft(Math.max(0, Math.round((t.expires - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [t.expires]);

  if (result) {
    return (
      <section className={card} role="status">
        <h2 className="text-lg font-semibold">{result.ok ? "Done" : result.done ? "Please check" : "Not sent"}</h2>
        <p className={`mt-2 text-sm ${result.ok ? "text-gain" : "text-loss"}`}>{result.message}</p>
        <div className="mt-5 flex gap-3">
          <Link href="/portfolio/stocks" className={`${btn} bg-accent text-white`}>See your orders</Link>
          <button onClick={onBack} className={`${btn} text-muted hover:text-foreground`}>{result.done ? "New order" : "Back"}</button>
        </div>
      </section>
    );
  }
  const later = d.runAt != null;
  const cost = `about ${fmtMoney(t.amountUsd)}`;
  return (
    <section className={card}>
      <h2 className={heading}>{later ? "Check and schedule" : "Check and buy"}</h2>
      <div className="mt-4 max-w-md">
        <Facts
          rows={[
            ["Buy", <strong key="s">{d.symbol}</strong>],
            ["Order", `${ORDER_TYPE_LABEL[d.type]}${d.type === "MARKET" ? "" : d.duration === "GTC" ? ", until cancelled" : ", today only"}`],
            ["Shares", `${later && d.by === "usd" && d.type === "MARKET" ? "about " : ""}${fmtQty(t.shares)}`],
            ["Price now", fmtPrice(t.askUsd)],
            ...(d.limitUsd != null ? [["Limit", fmtPrice(d.limitUsd)] as [string, string]] : []),
            ...(d.stopUsd != null ? [["Stop", fmtPrice(d.stopUsd)] as [string, string]] : []),
            ["Estimated cost", <strong key="c">{fmtMoney(t.amountUsd)}</strong>],
            ...(later
              ? [["Runs", `${new Date(d.runAt!).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}, Melbourne time`] as [string, string]]
              : []),
            ...(d.maxPriceUsd != null ? [["Only if at or below", fmtPrice(d.maxPriceUsd)] as [string, string]] : []),
          ]}
        />
      </div>
      {later && d.type === "MARKET" && (
        <p className="mt-4 text-sm text-muted">
          {d.maxPriceUsd == null ? "Buys at whatever the price is at that time. " : ""}You&apos;ll get a Telegram message when it runs. You can cancel it on the Stocks tab until then.
        </p>
      )}
      {state.notes.map((n) => <p key={n} className="mt-3 text-sm text-muted">{n}</p>)}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button
          disabled={pending || left === 0}
          onClick={() => start(async () => setResult(await confirmBuy(t.id).catch(() => ({
            done: true, ok: false, message: "The connection dropped. Check your orders on the Stocks tab and in Schwab before trying again.",
          }))))}
          className={`${btn} bg-accent text-white`}
        >
          {pending ? "Sending…" : later ? `Schedule ${d.symbol} for ${cost}` : `Buy ${d.symbol} for ${cost}`}
        </button>
        <button disabled={pending} onClick={onBack} className={`${btn} text-muted hover:text-foreground`}>Change</button>
        <span className="text-xs text-muted tabular-nums">{left > 0 ? `${left}s left` : "Expired. Press Change and review again."}</span>
      </div>
    </section>
  );
}

export interface BuyScreenProps {
  enabled: boolean;
  initialSymbol: string;
  initialAmount: string;
  holdings: string[];
  watching: string[];
  cashUsd: number;
  limitUsd: number;
  leftTodayUsd: number;
  marketOpen: boolean;
  presets: { label: string; value: string }[];
}

export default function BuyScreen(p: BuyScreenProps) {
  const [state, action, pending] = useActionState<ReviewState, FormData>(reviewBuy, { step: "form" });
  const [closed, setClosed] = useState("");
  const [symbol, setSymbol] = useState(p.initialSymbol);
  const [info, setInfo] = useState<StockInfo | null>(null);
  const [lookupError, setLookupError] = useState("");
  const [loading, startLookup] = useTransition();
  const latest = useRef("");

  const [type, setType] = useState<OrderType>("MARKET");
  const [by, setBy] = useState<"usd" | "shares">("usd");
  const [size, setSize] = useState(p.initialAmount);
  const [limit, setLimit] = useState("");
  const [stop, setStop] = useState("");
  const [duration, setDuration] = useState<"DAY" | "GTC">("GTC");
  // While the market is closed a market order can only be scheduled.
  const [when, setWhen] = useState<"now" | "later">(p.marketOpen ? "now" : "later");
  const [runAt, setRunAt] = useState(p.presets[0]?.value ?? "");
  const [maxPrice, setMaxPrice] = useState("");
  const [reason, setReason] = useState("");

  const look = useCallback((raw: string) => {
    const s = raw.trim().toUpperCase();
    if (!s || s === latest.current) return;
    latest.current = s;
    startLookup(async () => {
      const r = await lookupStock(s).catch(() => ({ error: "Couldn't load that stock. Try again." }));
      if (latest.current !== s) return; // a newer pick won
      if ("error" in r) {
        latest.current = "";
        setInfo(null);
        setLookupError(r.error);
      } else {
        setInfo(r);
        setLookupError("");
      }
    });
  }, []);
  useEffect(() => {
    if (p.initialSymbol) look(p.initialSymbol);
  }, [p.initialSymbol, look]);

  const pick = (s: string) => {
    setSymbol(s);
    look(s);
  };

  if (state.step === "review" && state.ticket.id !== closed) return <Review key={state.ticket.id} state={state} onBack={() => setClosed(state.ticket.id)} />;

  const n = Number(size.replace(/[$,]/g, "")) || 0;
  const priceEach = Number((type === "LIMIT" || type === "STOP_LIMIT" ? limit : type === "STOP" ? stop : "").replace(/[$,]/g, "")) || info?.priceUsd || 0;
  const shares = by === "shares" ? n : priceEach > 0 ? sharesFor(n, priceEach) : 0;
  const cost = by === "usd" ? n : n * priceEach;
  const heldShares = info?.held?.shares ?? 0;
  const newAvg = info && shares > 0 ? (info.held && info.held.avgUsd == null ? null : (heldShares * (info.held?.avgUsd ?? 0) + cost) / (heldShares + shares)) : null;
  const weight = (v: number) => (info && info.portfolioUsd > 0 ? `${((v / info.portfolioUsd) * 100).toFixed(1)}%` : "—");
  const spendable = Math.floor(Math.min(p.cashUsd, p.limitUsd, p.leftTodayUsd) * 100) / 100;
  const others = p.watching.filter((s) => !p.holdings.includes(s));

  return (
    <div className="grid lg:grid-cols-[3fr_2fr] gap-6 items-start">
      <form action={action} className={`${card} space-y-6`}>
        {!p.enabled && (
          <p className="p-3 rounded-xl border border-foreground/10 bg-surface-2/40 text-sm">
            Buying is switched off. Set <code className="font-mono">ORDERS_ENABLED</code> to 1 in Vercel to turn it on. You can still look around.
          </p>
        )}
        <div className="space-y-3">
          <h2 className={heading}>What</h2>
          <div className="flex gap-2">
            <input
              name="symbol" required maxLength={8} value={symbol} aria-label="Ticker" placeholder="VOO" autoComplete="off"
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              onBlur={() => look(symbol)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault(); // look it up instead of submitting half a form
                look(symbol);
              }}
              className={`${input} max-w-40 font-semibold`}
            />
            <button type="button" onClick={() => look(symbol)} className={`${btn} py-2 border border-foreground/10 text-muted hover:text-foreground`}>{loading ? "Loading…" : "Look up"}</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {p.holdings.slice(0, 12).map((s) => <button key={s} type="button" onClick={() => pick(s)} className={`${chip} ${s === symbol ? chipOn : chipOff}`}>{s}</button>)}
            {others.map((s) => <button key={s} type="button" onClick={() => pick(s)} className={`${chip} border-dashed ${s === symbol ? chipOn : chipOff}`}>{s}</button>)}
          </div>
          {lookupError && <p role="status" className="text-sm text-loss">{lookupError}</p>}
        </div>

        <div className="space-y-3">
          <h2 className={heading}>How</h2>
          <input type="hidden" name="type" value={type} />
          <Segments label="Order type" value={type} onChange={setType} options={ORDER_TYPES.map((t) => [t, ORDER_TYPE_LABEL[t]])} />
          <p className="text-sm text-muted">{TYPE_HELP[type]}</p>
          {(type === "STOP" || type === "STOP_LIMIT") && (
            <label className="block text-xs text-muted space-y-1 max-w-48">
              <span>Stop price</span>
              <input name="stop" inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} placeholder="Above today's price" className={input} />
            </label>
          )}
          {(type === "LIMIT" || type === "STOP_LIMIT") && (
            <label className="block text-xs text-muted space-y-1 max-w-48">
              <span>Limit price</span>
              <input name="limit" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="The most you'd pay" className={input} />
            </label>
          )}
          {type === "LIMIT" && !!info?.dip?.levels.length && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              Buy levels
              {info.dip.levels.map((l) => (
                <button key={l.price} type="button" onClick={() => setLimit(l.price.toFixed(l.price >= 1 ? 2 : 4))} className={`${chip} ${chipOff}`}>
                  {fmtPrice(l.price)} ({fmtPct(l.distancePct, true)})
                </button>
              ))}
            </div>
          )}
          {type !== "MARKET" && (
            <>
              <input type="hidden" name="duration" value={duration} />
              <Segments label="How long it stays open" value={duration} onChange={setDuration} options={[["GTC", "Until I cancel"], ["DAY", "One day"]]} />
            </>
          )}
        </div>

        <div className="space-y-3">
          <h2 className={heading}>How much</h2>
          <input type="hidden" name="by" value={by} />
          <div className="flex flex-wrap items-center gap-3">
            <Segments label="Size in" value={by} onChange={(v) => { setBy(v); setSize(""); }} options={[["usd", "Dollars"], ["shares", "Shares"]]} />
            <input name="size" required inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} aria-label={by === "usd" ? "Amount in US dollars" : "Number of shares"} placeholder={by === "usd" ? "$50" : "0.5"} className={`${input} max-w-36 text-base font-semibold`} />
            {n > 0 && priceEach > 0 && <span className="text-sm text-muted tabular-nums">≈ {by === "usd" ? `${fmtQty(shares)} shares` : fmtMoney(cost)}</span>}
          </div>
          {by === "usd" && (
            <div className="flex flex-wrap gap-2">
              {[25, 50, 100, 250].map((v) => <button key={v} type="button" onClick={() => setSize(String(v))} className={`${chip} ${size === String(v) ? chipOn : chipOff}`}>${v}</button>)}
              {spendable >= 1 && <button type="button" onClick={() => setSize(spendable.toFixed(2))} className={`${chip} ${chipOff}`}>Max {fmtMoney(spendable)}</button>}
            </div>
          )}
          <p className="text-xs text-muted">
            Cash {fmtMoney(p.cashUsd)} · limit {fmtMoney(p.limitUsd)} per order, {fmtMoney(p.leftTodayUsd)} left today
          </p>
        </div>

        <div className="space-y-3">
          <h2 className={heading}>When</h2>
          <input type="hidden" name="when" value={when} />
          <Segments label="When to send it" value={when} onChange={setWhen} options={[["now", "Now"], ["later", "Pick a time"]]} />
          {when === "now" ? (
            <p className="text-sm text-muted">
              {p.marketOpen ? "The US market is open." : type === "MARKET" ? "The US market is closed, so a market order has to be scheduled." : "The US market is closed. Schwab holds this order until it opens."}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {p.presets.map((x) => (
                  <button key={x.value} type="button" onClick={() => setRunAt(x.value)} className={`${chip} ${x.value === runAt ? chipOn : chipOff}`}>
                    {x.label} · {niceTime(x.value)}
                  </button>
                ))}
              </div>
              <label className="block text-xs text-muted space-y-1 max-w-60">
                <span>Melbourne time</span>
                <input type="datetime-local" name="runAt" required value={runAt} onChange={(e) => setRunAt(e.target.value)} className={input} />
              </label>
              {type === "MARKET" && (
                <label className="block text-xs text-muted space-y-1 max-w-60">
                  <span>Highest price to pay (optional)</span>
                  <input name="maxPrice" inputMode="decimal" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} placeholder="Empty = any price" className={input} />
                </label>
              )}
            </>
          )}
        </div>

        <label className="block text-xs text-muted space-y-1">
          <span>Why are you buying? (optional, goes in your journal)</span>
          <input name="reason" maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className={input} />
        </label>

        {state.step === "form" && state.message && <p role="alert" className="text-sm text-loss">{state.message}</p>}
        <button disabled={pending || !p.enabled} className={`${btn} w-full bg-accent text-white`}>{pending ? "Checking with Schwab…" : "Review order"}</button>
      </form>

      <div className="space-y-6">
        {info ? (
          <>
            <section className={card}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <Link href={`/portfolio/markets/stock/${encodeURIComponent(info.symbol)}`} className="text-xl font-bold hover:text-accent">{info.symbol}</Link>
                  {info.name !== info.symbol && <p className="text-xs text-muted">{info.name}</p>}
                </div>
                <div className="text-right tabular-nums">
                  <div className="text-xl font-bold">{fmtPrice(info.priceUsd)}</div>
                  {info.changePct != null && <div className={`text-sm ${info.changePct >= 0 ? "text-gain" : "text-loss"}`}>{fmtPct(info.changePct, true)}</div>}
                </div>
              </div>
              <Spark closes={info.closes} />
              <p className="text-xs text-muted">Last 6 months</p>
              {info.dip && (
                <div className="mt-4 pt-4 border-t border-foreground/5">
                  <p className="text-sm"><strong>Dip score {info.dip.score}</strong> · {LABEL_TEXT[info.dip.label]}</p>
                  {info.dip.flags.map((f) => <p key={f} className="mt-1 text-xs text-muted">⚠ {FLAG_TEXT[f]}</p>)}
                </div>
              )}
            </section>
            <section className={card}>
              <h2 className={`${heading} mb-4`}>{shares > 0 ? "After this buy" : "You own"}</h2>
              <Facts
                rows={[
                  ["Shares", shares > 0 ? `${fmtQty(heldShares)} → ${fmtQty(heldShares + shares)}` : fmtQty(heldShares)],
                  ["Average cost", shares > 0 ? `${info.held ? fmtPrice(info.held.avgUsd) : "—"} → ${fmtPrice(newAvg)}` : fmtPrice(info.held?.avgUsd ?? null)],
                  ["Share of portfolio", shares > 0 ? `${weight(info.held?.valueUsd ?? 0)} → ${weight((info.held?.valueUsd ?? 0) + cost)}` : weight(info.held?.valueUsd ?? 0)],
                  ["Your target", info.targetPct == null ? "Not set" : `${info.targetPct}%`],
                ]}
              />
            </section>
          </>
        ) : (
          <section className={`${card} text-sm text-muted`}>{loading ? "Loading…" : "Pick a stock to see its price, dip score and what you already own."}</section>
        )}
      </div>
    </div>
  );
}
