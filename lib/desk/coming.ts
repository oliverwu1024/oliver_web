import { BRIEF_META, isBriefKind } from "@/lib/ai/briefs-shared";
import { dueJobs } from "@/worker/schedule.mjs";
import type { DeskEvent } from "./types";

const HALF_HOUR = 30 * 60_000;

/** The next few briefs, read from the worker's own schedule. Every brief runs on the hour or half hour. */
export function nextBriefs(now: number, count = 3): DeskEvent[] {
  const out: DeskEvent[] = [];
  const first = (Math.floor(now / HALF_HOUR) + 1) * HALF_HOUR;
  for (let t = first; out.length < count && t < first + 8 * 864e5; t += HALF_HOUR) {
    for (const job of dueJobs(new Date(t))) {
      if (isBriefKind(job)) out.push({ t, kind: "brief", text: `${BRIEF_META[job].label} brief` });
    }
  }
  return out.slice(0, count);
}

const SIGN_IN_NOTICE = 3 * 864e5;

export function comingUp(x: { now: number; orders: { t: number; text: string }[]; signInExpires: number | null }): DeskEvent[] {
  const events: DeskEvent[] = [...nextBriefs(x.now), ...x.orders.map((o) => ({ ...o, kind: "order" as const }))];
  if (x.signInExpires && x.signInExpires > x.now && x.signInExpires - x.now < SIGN_IN_NOTICE) {
    events.push({ t: x.signInExpires, kind: "signin", text: "Schwab sign-in runs out" });
  }
  return events.sort((a, b) => a.t - b.t).slice(0, 6);
}
