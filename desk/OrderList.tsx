"use client";

import { useEffect, useState } from "react";
import type { DeskListDraft, DeskListLine, DeskListRun } from "@/lib/desk/types";
import type { OrderRecord } from "@/lib/schwab/order";
import { fmtMoney, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { refresh, send } from "./store";
import { Ask, whenInNewYork } from "./ui";

type Done = { done?: boolean; ok: boolean; message?: string };

/** The time, kept up to date while the page is open. */
export function useNow(every = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

/** Fewer than this many lines are all shown; more fold behind "Show all". */
const FOLD = 8;

type Tone = "gain" | "level" | "loss" | "soft";
interface Row { key: string; symbol: string; usd: string; shares: string; status: string; tone: Tone }

/** How one sent or waiting line is going, from the list and its order at Schwab. */
function lineStatus(l: DeskListLine, order: OrderRecord | undefined, next: boolean): { status: string; tone: Tone } {
  if (l.state === "skipped") return { status: `Skipped${l.note ? `: ${l.note}` : ""}`, tone: "loss" };
  if (l.state === "waiting") return { status: next ? "Next" : "Waiting", tone: "soft" };
  if (!order) return { status: "Sent", tone: "level" };
  if (order.filledShares > 0 && order.fillPriceUsd != null) return { status: `Bought at ${fmtPrice(order.fillPriceUsd)}`, tone: "gain" };
  if (order.status === "working" || order.status === "submitting" || order.status === "unknown") return { status: "Sent, waiting to fill", tone: "level" };
  return { status: `Not bought${order.message ? `: ${order.message}` : ""}`, tone: "loss" };
}

/**
 * An order list in the chat, as one card that moves along: checked, then confirmed
 * (or waiting for the open), then being sent, then done. Only the newest checked list
 * can be confirmed, and nothing is bought until it is.
 */
export function ListCard({ draft, run, orders = [], latest = false }: { draft?: DeskListDraft; run?: DeskListRun | null; orders?: OrderRecord[]; latest?: boolean }) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Done | null>(null);
  const [open, setOpen] = useState(false);
  const now = useNow();
  const mine = run && (!draft || run.id === draft.id) ? run : null;
  if (!draft && !mine) return null;

  const confirm = async () => {
    setSending(true);
    const r = (await send("orders", { do: "list-confirm", id: draft!.id })) as Done;
    setSending(false);
    // No answer isn't the same as no order, so never invite a second try.
    setResult("ok" in r ? r : { ok: false, message: "The connection dropped. Check this list again in a minute before trying again." });
    refresh("stocks");
  };

  let rows: Row[];
  let badge: { text: string; tone: Tone } | null = null;
  let progress: number | null = null;
  let foot = "";
  const going = mine != null && mine.finishedAt == null;
  if (mine) {
    const byId = new Map(orders.map((o) => [o.id, o]));
    const lines = [...mine.lines, ...(mine.rest ? [mine.rest] : [])];
    const nextAt = mine.lines.findIndex((l) => l.state === "waiting");
    rows = mine.lines.map((l, i) => {
      const order = l.orderId ? byId.get(l.orderId) : undefined;
      const shares = order?.filledShares ? fmtQty(order.filledShares) : order ? fmtQty(order.shares) : draft?.rows.find((r) => r.symbol === l.symbol)?.shares;
      return { key: `${l.symbol}-${i}`, symbol: l.symbol, usd: fmtMoney(l.usd), shares: shares == null ? "" : String(shares), ...lineStatus(l, order, i === nextAt) };
    });
    if (mine.restTo) {
      const rest = mine.rest;
      const order = rest?.orderId ? byId.get(rest.orderId) : undefined;
      rows.push({
        key: "rest", symbol: mine.restTo, usd: rest && rest.usd > 0 ? fmtMoney(rest.usd) : "The rest", shares: order ? fmtQty(order.filledShares || order.shares) : "",
        ...(rest ? lineStatus(rest, order, false) : { status: "After the others fill", tone: "soft" as Tone }),
      });
    }
    const total = mine.lines.length + (mine.restTo ? 1 : 0);
    const done = lines.filter((l) => l.state !== "waiting").length;
    const bought = orders.reduce((n, o) => n + (o.fillPriceUsd != null ? o.filledShares * o.fillPriceUsd : 0), 0);
    if (!going) badge = { text: lines.some((l) => l.note === "You stopped the list.") ? "Stopped" : "Done", tone: "soft" };
    else if (mine.startAt > now) badge = { text: `Starts ${whenInNewYork(mine.startAt)}, New York`, tone: "level" };
    else badge = { text: `Sending ${Math.min(done + 1, total)} of ${total}`, tone: "level" };
    progress = going ? done / Math.max(1, total) : null;
    foot = `Bought so far ${fmtMoney(bought)}${going ? " · a few each minute · Telegram gets one message when it's done" : ""}`;
  } else {
    rows = draft!.rows.filter((r) => !r.problem).map((r) => ({
      key: r.symbol, symbol: r.symbol, usd: fmtMoney(r.usd!), shares: `${fmtQty(r.shares!)}`, status: r.toppedUp ? "Topped up to Schwab's $1 minimum" : "", tone: "soft" as Tone,
    }));
    if (draft!.rest) rows.push({ key: "rest", symbol: draft!.rest.symbol, usd: "The rest", shares: draft!.rest.estimateUsd == null ? "" : `≈ ${fmtMoney(draft!.rest.estimateUsd)}`, status: "After the others fill", tone: "soft" });
  }
  const left = draft?.rows.filter((r) => r.problem) ?? [];
  const shown = open || rows.length <= FOLD ? rows : [...rows.slice(0, FOLD - 2), ...rows.slice(-1)];
  const hidden = rows.length - shown.length;
  const expired = now > (draft?.expires ?? 0);

  return (
    <section className="dk-card" aria-label="Order list">
      <header className="dk-card-head">
        <h2>Order list</h2>
        {badge && <span className={`dk-badge dk-${badge.tone}`}>{badge.text}</span>}
        {!mine && draft && <span className="dk-soft dk-small">{draft.rows.length - left.length} orders, about {fmtMoney(draft.totalUsd)} · starts {draft.startsNow ? "as soon as you confirm" : `${whenInNewYork(draft.startAt)}, New York`}</span>}
        {going && <span className="dk-card-act"><Ask what="Stop the rest of the order list" label="Stop the rest" yes="Yes, stop it" run={async () => { const r = await send("orders", { do: "list-stop", id: mine.id }); refresh("stocks"); return r; }} /></span>}
      </header>
      {progress != null && <div className="dk-progress" aria-hidden="true"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
      <div className="dk-scroll">
        <table className="dk-table dk-card-table">
          <thead><tr><th>Stock</th><th>Dollars</th><th>Shares</th><th>{mine ? "Status" : ""}</th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.key}>
                <th>{r.symbol}</th><td>{r.usd}</td><td>{r.shares}</td><td className={`dk-${r.tone}`}>{r.status}</td>
              </tr>
            ))}
            {left.map((r) => <tr key={`left-${r.symbol}`}><th className="dk-soft">{r.symbol}</th><td className="dk-soft">{r.usd == null ? "" : fmtMoney(r.usd)}</td><td /><td className="dk-loss">{r.problem}</td></tr>)}
          </tbody>
        </table>
      </div>
      {hidden > 0 && <button type="button" className="dk-link dk-card-more" onClick={() => setOpen(true)}>Show all {rows.length}</button>}
      <footer className="dk-card-foot">
        {mine ? <p className="dk-soft dk-small">{foot}</p> : (
          <>
            {draft!.freeUsd != null && <p className="dk-soft dk-small">Available {fmtMoney(draft!.freeUsd)}{draft!.setAsideUsd > 0 ? `, after ${fmtMoney(draft!.setAsideUsd)} set aside for scheduled orders` : ""}.</p>}
            {draft!.warnings.map((w) => <p key={w} className="dk-warn">{w}</p>)}
            {result ? <p role="status" className={result.ok ? "" : "dk-warn"}>{result.message}</p>
              : rows.length === 0 ? <p className="dk-warn">Nothing in this list can be bought.</p>
              : latest ? (
                <>
                  <button type="button" className="dk-primary" disabled={sending || expired} onClick={() => void confirm()}>
                    {sending ? "Confirming…" : expired ? "This list has expired. Ask Claude to check it again." : `Confirm ${rows.length - (draft!.rest ? 1 : 0)} orders${draft!.rest ? " + the rest" : ""}`}
                  </button>
                  {!expired && <p className="dk-soft dk-small">Good for {Math.max(1, Math.round((draft!.expires - now) / 60_000))} more minutes. Nothing is bought until you press it.</p>}
                </>
              ) : <p className="dk-soft dk-small">Replaced by a newer list below.</p>}
          </>
        )}
      </footer>
    </section>
  );
}
