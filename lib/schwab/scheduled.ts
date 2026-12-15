import "server-only";
import { fmtMoney } from "@/lib/portfolio/format";
import { withLock } from "@/lib/portfolio/once";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { sendToOwner } from "@/lib/telegram/api";
import { checkDraft } from "./checks";
import { isOpenOrder, type Draft } from "./order";
import { loadOrders, syncOrders } from "./orders";
import { submitOrder } from "./submit";

/**
 * Orders the owner confirmed for later. The worker calls runScheduled every
 * minute while the market is open; it can only run what is in this list, when
 * it is due. Nothing but the owner's confirm action adds to it.
 */
export interface Scheduled {
  id: string;
  draft: Draft & { runAt: number };
  createdAt: number;
}

const DOC = "scheduled-orders";
export const MAX_SCHEDULED = 10;
const nyDay = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(t);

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

const tell = (text: string) =>
  sendToOwner(text, { link: { text: "Open Stocks", path: "/portfolio/stocks" } }).catch((e) => console.warn("[scheduled]", e instanceof Error ? e.message : e));

/** Run everything that is due, then follow up on orders still waiting. Returns how many were handled. */
export async function runScheduled(now = Date.now()): Promise<number> {
  let handled = 0;
  for (const s of (await loadScheduled()).filter((x) => x.draft.runAt <= now)) {
    const what = describeDraft(s.draft);
    const skip = async (why: string) => {
      if (!(await takeScheduled(s.id))) return;
      handled++;
      await tell(`⏭️ **Skipped your scheduled order** for ${what}. ${why} Nothing was bought.`);
    };
    // Keep trying for the rest of that trading day, but never spill into another one.
    if (nyDay(now) !== nyDay(s.draft.runAt)) {
      await skip("Schwab couldn't be reached before the market closed that day.");
      continue;
    }
    let checked;
    try {
      checked = await checkDraft(s.draft);
    } catch (e) {
      console.warn("[scheduled]", e instanceof Error ? e.message : e);
      continue; // Schwab hiccup: the next minute tries again, until the market closes
    }
    if ("stop" in checked) {
      await skip(checked.stop);
      continue;
    }
    if (!(await takeScheduled(s.id))) continue; // cancelled, or another run has it
    handled++;
    const r = await submitOrder(s.id, s.draft, checked);
    // Fills and refusals found by syncOrders announce themselves.
    if (r.sent && (r.record.status === "working" || r.record.status === "unknown" || r.record.status === "submitting")) {
      await tell(r.ok ? `📨 **Sent your scheduled order** for ${what}. Waiting for it to fill.` : `⚠️ **Your scheduled order for ${what} is unconfirmed.** ${r.message}`);
    } else if (r.sent && !r.ok && r.record.schwabId == null) {
      await tell(`❌ **Your scheduled order for ${what} was refused.** ${r.message}`);
    }
  }
  if ((await loadOrders()).some(isOpenOrder)) await syncOrders();
  return handled;
}
