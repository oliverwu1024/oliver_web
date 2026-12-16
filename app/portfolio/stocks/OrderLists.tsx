"use client";

import { useState, useTransition } from "react";
import { fmtMoney, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { ORDER_TYPE_LABEL, type OrderRecord, type OrderStatus } from "@/lib/schwab/order";
import type { Scheduled } from "@/lib/schwab/scheduled-store";
import { cancelOrder, cancelScheduled, type ConfirmState } from "./order-actions";

const STATUS: Record<OrderStatus, string> = {
  submitting: "Sending", unknown: "Unconfirmed, check Schwab", working: "Waiting to fill", filled: "Bought", rejected: "Refused", canceled: "Cancelled", "not-placed": "Not placed",
};
const when = (t: number) =>
  new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function CancelButton({ label, run }: { label: string; run: () => Promise<ConfirmState> }) {
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  if (message) return <span role="status" className="text-xs text-muted">{message}</span>;
  if (!asking) return <button onClick={() => setAsking(true)} aria-label={label} className="text-xs text-muted hover:text-loss">Cancel</button>;
  return (
    <span className="flex gap-3 text-xs">
      <button
        disabled={pending}
        onClick={() => start(async () => setMessage((await run().catch(() => ({ message: "That didn't work. Reload and try again." }))).message))}
        className="text-loss"
      >
        {pending ? "Cancelling…" : "Yes, cancel it"}
      </button>
      <button onClick={() => setAsking(false)} className="text-muted">Keep</button>
    </span>
  );
}

export default function OrderLists({ orders, scheduled }: { orders: OrderRecord[]; scheduled: Scheduled[] }) {
  return (
    <>
      {scheduled.length > 0 && (
        <section className="p-6 rounded-2xl bg-surface border border-accent/30">
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Scheduled</h2>
          <ul className="mt-2 divide-y divide-foreground/5 text-sm">
            {scheduled.map(({ id, draft: d }) => (
              <li key={id} className="py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span>
                  <span className="font-semibold">{d.by === "usd" ? `${fmtMoney(d.size)} of ${d.symbol}` : `${fmtQty(d.size)} ${d.symbol}`}</span>
                  <span className="text-muted">
                    {" "}· {ORDER_TYPE_LABEL[d.type]}
                    {d.limitUsd != null && ` at ${fmtPrice(d.limitUsd)}`}
                    {d.maxPriceUsd != null && `, only up to ${fmtPrice(d.maxPriceUsd)}`}
                  </span>
                  <span className="block text-xs text-muted">{new Date(d.runAt).toLocaleString("en-AU", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} New York time</span>
                </span>
                <CancelButton label={`Cancel scheduled ${d.symbol} order`} run={() => cancelScheduled(id)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {orders.length > 0 && (
        <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
          <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Orders placed here</h2>
          <ul className="mt-2 divide-y divide-foreground/5 text-sm">
            {orders.map((o) => (
              <li key={o.id} className="py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span>
                  <span className="font-semibold">{o.symbol}</span>{" "}
                  <span className="tabular-nums">{fmtQty(o.filledShares || o.shares)} at {fmtPrice(o.fillPriceUsd ?? o.estPriceUsd)}</span>
                  <span className="block text-xs text-muted">
                    {ORDER_TYPE_LABEL[o.type ?? "MARKET"]}{o.duration === "GTC" && ", until cancelled"} · {when(o.placedAt)}
                  </span>
                </span>
                <span className="flex items-center gap-4">
                  <span className={o.status === "filled" ? "text-gain" : o.status === "working" ? "text-muted" : "text-loss"}>{STATUS[o.status]}</span>
                  {o.status === "working" && o.schwabId && <CancelButton label={`Cancel ${o.symbol} order`} run={() => cancelOrder(o.id)} />}
                </span>
                {o.message && o.status !== "filled" && <span className="w-full text-xs text-muted">{o.message}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
