import "server-only";
import { fmtMoney } from "@/lib/portfolio/format";
import { withLock } from "@/lib/portfolio/once";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import type { Draft } from "./order";

/** The list of orders waiting for their time. Running them is in scheduled.ts. */

export interface Scheduled {
  id: string;
  draft: Draft & { runAt: number };
  createdAt: number;
  /** What it was estimated to cost when it was reviewed. Older ones don't have it. */
  amountUsd?: number;
}

const DOC = "scheduled-orders";
export const MAX_SCHEDULED = 40;

export async function loadScheduled(): Promise<Scheduled[]> {
  const s = await readEncrypted<Scheduled[]>(DOC);
  return Array.isArray(s) ? s : [];
}

export const addScheduled = (s: Scheduled): Promise<boolean> =>
  withLock("scheduled", async () => {
    const all = await loadScheduled();
    if (all.some((x) => x.id === s.id)) return true;
    if (all.length >= MAX_SCHEDULED) return false;
    await writeEncrypted(DOC, [...all, s].sort((a, b) => a.draft.runAt - b.draft.runAt));
    return true;
  });

/** Take an entry off the list. Only one caller gets true, so cancelling and running can't both win. */
export const takeScheduled = (id: string): Promise<boolean> =>
  withLock("scheduled", async () => {
    const all = await loadScheduled();
    const rest = all.filter((x) => x.id !== id);
    if (rest.length === all.length) return false;
    await writeEncrypted(DOC, rest);
    return true;
  });

export const describeDraft = (d: Draft) =>
  `${d.by === "usd" ? `${fmtMoney(d.size)} of ${d.symbol}` : `${d.size} ${d.symbol}`}${d.limitUsd != null ? ` at ${fmtMoney(d.limitUsd)} or less` : ""}`;
