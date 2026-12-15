import "server-only";
import { sendToOwner } from "@/lib/telegram/api";
import { checkDraft } from "./checks";
import { isOpenOrder } from "./order";
import { loadOrders, syncOrders } from "./orders";
import { describeDraft, loadScheduled, takeScheduled } from "./scheduled-store";
import { submitOrder } from "./submit";

/**
 * Orders the owner confirmed for later. The worker calls runScheduled every
 * minute while the market is open; it can only run what is in this list, when
 * it is due. Nothing but the owner's confirm action adds to it.
 */

const nyDay = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(t);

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
