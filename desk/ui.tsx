"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { ORDER_TZ } from "@/lib/market/zoned";
import { fmtMoney, fmtPct } from "@/lib/portfolio/format";
import { go, send, type Answer, type Loaded } from "./store";

/** A link inside the desk. Opening in a new tab still works. */
export function Go({ to, className, current, children }: { to: string; className?: string; current?: boolean; children: ReactNode }) {
  const click = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    go(to);
  };
  return <a href={to} onClick={click} className={className} aria-current={current ? "page" : undefined}>{children}</a>;
}

export function Choice<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: readonly (readonly [T, string])[]; onPick: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="dk-choice">
      {options.map(([k, text]) => (
        <button key={k} type="button" className="dk-option" aria-pressed={k === value} onClick={() => onPick(k)}>{text}</button>
      ))}
    </div>
  );
}

export const whole = (v: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(v).replace("-", "−");

export const tone = (v: number | null | undefined) => (v == null || Math.abs(v) < 0.005 ? undefined : v > 0 ? "dk-up" : "dk-down");
export const money = (v: number, currency: string) => fmtMoney(v, currency).replace("-", "−");
export const signed = (v: number, currency: string) => `${v < 0 ? "−" : "+"}${fmtMoney(Math.abs(v), currency)}`;
export const percent = (v: number | null | undefined) => (v == null ? "" : Math.abs(v) < 0.005 ? "0.00%" : fmtPct(v, true));

/** Without a time zone, it follows the phone or computer that is showing it. */
const clock = (timeZone: string | undefined, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-AU", { timeZone, ...o });
function speaker(timeZone?: string) {
  const weekdayTime = clock(timeZone, { weekday: "long", hour: "numeric", minute: "2-digit" });
  const dateTime = clock(timeZone, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return (t: number, now = Date.now()) => (t > now - 12 * 36e5 && t < now + 6 * 864e5 ? weekdayTime : dateTime).format(t).replace(" at ", ", ");
}
/** "Wednesday 12:30 am" for the coming days, with the date for anything else. */
export const when = speaker();
/** The same on the US market's clock, which orders are timed by. */
export const whenInNewYork = speaker(ORDER_TZ);
const date: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" };
export const day = (t: number) => clock(undefined, date).format(t);
/** When net worth was recorded. After about three months only one a day is kept, so then the day says enough, in Melbourne where it is counted. */
export const recorded = (t: number, now = Date.now()) => (now - t > 90 * 864e5 ? clock("Australia/Melbourne", date).format(t) : when(t, now));

export function ago(t: number, now = Date.now()) {
  const m = Math.round((now - t) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 36 * 60 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} days ago`;
}

// A plain link on purpose: signing in happens outside this app.
const SIGN_IN = "/api/auth/signin?callbackUrl=/desk";

/** Shows what there is. A failed refresh never hides numbers that already loaded. */
export function Show<T>({ from, what, children }: { from: Loaded<T>; what: string; children: (data: T) => ReactNode }) {
  if (from.error === "signed-out") {
    return <p className="dk-note">Your sign-in has run out. <a href={SIGN_IN}>Sign in again</a></p>;
  }
  return (
    <>
      {from.error && (
        <p role="alert" className="dk-note">
          {from.data ? `Couldn't refresh ${what}, so this may be out of date.` : `Couldn't load ${what}: ${from.error}.`}{" "}
          <button type="button" className="dk-link" onClick={from.reload}>Try again</button>
        </p>
      )}
      {from.data !== undefined ? children(from.data) : !from.error && <p className="dk-soft dk-late">Loading {what}…</p>}
    </>
  );
}

/** A button that asks once more before doing something that can't be undone. */
export function Ask({ what, label, yes, run }: { what: string; label: string; yes: string; run: () => Promise<Answer> }) {
  const [step, setStep] = useState<"rest" | "asking" | "busy" | "done">("rest");
  const [note, setNote] = useState("");
  if (step === "done") return <span role="status" className="dk-soft">{note}</span>;
  if (step === "rest") {
    return (
      <span>
        <button type="button" className="dk-link" aria-label={what} onClick={() => setStep("asking")}>{label}</button>
        {note && <span role="alert" className="dk-down"> {note}</span>}
      </span>
    );
  }
  return (
    <span className="dk-choice">
      <button type="button" className="dk-option" disabled={step === "busy"} onClick={async () => {
        setStep("busy");
        const r = await run();
        setNote(r.message ?? (r.ok ? "Done." : "That didn't work."));
        setStep(r.ok ? "done" : "rest"); // a failure can be tried again
      }}>{step === "busy" ? "Working…" : yes}</button>
      <button type="button" className="dk-option" disabled={step === "busy"} onClick={() => setStep("rest")}>Keep</button>
    </span>
  );
}

/** Where an answer came from. */
export function Sources({ from }: { from?: { title: string; url: string }[] }) {
  if (!from?.length) return null;
  return (
    <div className="dk-sources">
      Sources
      <ul>{from.map((s) => <li key={s.url}><a href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.title}</a></li>)}</ul>
    </div>
  );
}

/** A form that saves through the desk's own address. Fields are read by name when it's sent. */
export function Save({ to, button, also, children, onSaved, clear }: {
  to: string; button: string; also?: Record<string, string>; children: ReactNode; onSaved: () => void;
  /** Empty the fields after saving, ready for the next one. */
  clear?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Answer | null>(null);
  return (
    <form className="dk-stack" onSubmit={async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      setBusy(true);
      setNote(null);
      const r = await send(`act/${to}`, { ...Object.fromEntries([...new FormData(form)].filter(([, v]) => typeof v === "string")), ...also });
      setBusy(false);
      setNote(r);
      if (!r.ok) return;
      if (clear) form.reset();
      onSaved();
    }}>
      {children}
      <div className="dk-controls"><button className="dk-primary" disabled={busy}>{busy ? "Saving…" : button}</button>{note?.message && <span role="status" className={note.ok ? "dk-soft" : "dk-down"}>{note.message}</span>}</div>
    </form>
  );
}
