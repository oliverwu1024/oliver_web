"use client";

import { useEffect, useState } from "react";
import type { DeskListDraft, DeskListRun } from "@/lib/desk/types";
import { fmtMoney, fmtQty } from "@/lib/portfolio/format";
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

const starts = (d: Pick<DeskListDraft, "startAt" | "startsNow">) => (d.startsNow ? "as soon as you confirm" : `${whenInNewYork(d.startAt)}, New York time`);

/** The list Claude checked. Only the newest can be confirmed, and nothing is bought until it is. */
export function ListDraft({ list, latest }: { list: DeskListDraft; latest: boolean }) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Done | null>(null);
  const expired = useNow() > list.expires;
  const left = list.rows.filter((r) => r.problem);
  const good = list.rows.filter((r) => !r.problem);
  const confirm = async () => {
    setSending(true);
    const r = (await send("orders", { do: "list-confirm", id: list.id })) as Done;
    setSending(false);
    // No answer isn't the same as no order, so never invite a second try.
    setResult("done" in r || "ok" in r ? r : { ok: false, message: "The connection dropped. Check the progress below before trying again." });
    refresh("stocks");
  };
  return (
    <section className="dk-stack dk-list" aria-label="Order list">
      <div className="dk-scroll">
        <table className="dk-table dk-numbers">
          <thead><tr><th>Stock</th><th>Dollars</th><th>About</th></tr></thead>
          <tbody>
            {good.map((r) => (
              <tr key={r.symbol}><th>{r.symbol}</th><td>{fmtMoney(r.usd!)}</td><td>{fmtQty(r.shares!)} sh{r.toppedUp ? ", topped up to $1" : ""}</td></tr>
            ))}
            {list.rest && <tr><th>{list.rest.symbol}</th><td>The rest</td><td>{list.rest.estimateUsd == null ? "Once the others fill" : `About ${fmtMoney(list.rest.estimateUsd)}`}</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="dk-say">{good.length} orders, about {fmtMoney(list.totalUsd)}{list.rest ? `, then the rest of your cash to ${list.rest.symbol}` : ""}. Starts {starts(list)}.</p>
      {list.freeUsd != null && <p className="dk-soft">Available now: {fmtMoney(list.freeUsd)}{list.setAsideUsd > 0 ? `, after ${fmtMoney(list.setAsideUsd)} set aside for scheduled orders` : ""}.</p>}
      {left.map((r) => <p key={`left-${r.symbol}`} className="dk-warn">{r.problem}</p>)}
      {list.warnings.map((w) => <p key={w} className="dk-warn">{w}</p>)}
      {result ? (
        <p role="status" className={result.ok ? "dk-say" : "dk-warn"}>{result.message}</p>
      ) : latest ? (
        <button type="button" className="dk-primary" disabled={sending || expired} onClick={() => void confirm()}>
          {sending ? "Confirming…" : expired ? "This list has expired. Ask Claude to check it again." : `Confirm ${good.length}${list.rest ? " + the rest" : ""} orders`}
        </button>
      ) : (
        <p className="dk-soft dk-small">Replaced by a newer list below.</p>
      )}
    </section>
  );
}

const MARK = { waiting: "Waiting", sent: "Sent", skipped: "Skipped" } as const;

/** How the confirmed list is going. */
export function ListProgress({ run }: { run: DeskListRun }) {
  const lines = [...run.lines, ...(run.rest ? [run.rest] : [])];
  const sent = lines.filter((l) => l.state === "sent").length;
  const going = run.finishedAt == null;
  const now = useNow();
  return (
    <section className="dk-stack" aria-label="Order list progress">
      <h2>{going ? "Order list being sent" : "Last order list"}</h2>
      <p className="dk-soft">
        {going
          ? run.startAt > now ? `Starts ${whenInNewYork(run.startAt)}, New York time.` : `${sent} of ${run.lines.length + (run.restTo ? 1 : 0)} sent so far, a few each minute.`
          : `Finished ${whenInNewYork(run.finishedAt!)}, New York time. ${sent} sent.`}
      </p>
      <ul className="dk-stack">
        {lines.map((l, i) => (
          <li key={`${l.symbol}-${i}`}><b>{l.symbol}</b> {l.usd > 0 ? fmtMoney(l.usd) : run.rest === l ? "the rest" : ""}: {MARK[l.state]}{l.note && l.state === "skipped" ? `. ${l.note}` : ""}</li>
        ))}
        {going && run.restTo && !run.rest && <li><b>{run.restTo}</b> the rest of the cash: Waiting for the others to fill</li>}
      </ul>
      {going && <Ask what="Stop the order list" label="Stop the rest" yes="Yes, stop it" run={async () => { const r = await send("orders", { do: "list-stop", id: run.id }); refresh("stocks"); return r; }} />}
    </section>
  );
}
