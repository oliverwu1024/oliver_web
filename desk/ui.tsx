"use client";

import type { MouseEvent, ReactNode } from "react";
import { fmtMoney, fmtPct } from "@/lib/portfolio/format";
import { go, type Loaded } from "./store";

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

const melbourne = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", ...o });
const weekdayTime = melbourne({ weekday: "long", hour: "numeric", minute: "2-digit" });
const dateTime = melbourne({ weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
/** "Wednesday, 12:30 am" for the next few days, with the date after that. */
export const when = (t: number, now = Date.now()) => (Math.abs(t - now) < 6 * 864e5 ? weekdayTime : dateTime).format(t).replace(" at ", ", ");
export const day = (t: number) => melbourne({ day: "numeric", month: "long", year: "numeric" }).format(t);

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
