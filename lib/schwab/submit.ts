import "server-only";
import { claimOnce } from "@/lib/portfolio/once";
import type { Checked } from "./checks";
import { readPreview, type Draft, type OrderRecord } from "./order";
import { putOrder, syncOrders } from "./orders";
import { placeBuy } from "./place";

export type SubmitResult = { sent: false } | { sent: true; ok: boolean; message: string; record: OrderRecord };

/** Send one checked order, once per id, and record it. The only caller of placeBuy. */
export async function submitOrder(id: string, d: Draft, c: Checked): Promise<SubmitResult> {
  // Last step before money moves: an id can be used once, even by two requests at the same instant.
  if (!(await claimOnce(`order:${id}`))) return { sent: false };

  const record: OrderRecord = {
    id, schwabId: null, symbol: d.symbol, type: d.type, duration: d.duration, shares: c.shares, amountUsd: c.amountUsd, estPriceUsd: c.priceUsd,
    reason: d.reason, placedAt: Date.now(), status: "submitting", filledShares: 0, fillPriceUsd: null,
  };
  await putOrder(record); // saved first, so an order can never exist that we have no trace of
  const r = await placeBuy(c.hash, c.order);
  try {
    if (r.outcome === "refused") {
      const why = readPreview(r.status, r.body).messages.join(" ");
      const rejected: OrderRecord = { ...record, status: "rejected", message: why };
      await putOrder(rejected);
      return { sent: true, ok: false, message: `Schwab refused the order: ${why}`, record: rejected };
    }
    const sent: OrderRecord = { ...record, schwabId: r.outcome === "placed" ? r.schwabId : null, status: r.outcome === "placed" ? "working" : "unknown" };
    await putOrder(sent);
    await new Promise((res) => setTimeout(res, 1500)); // market orders usually fill at once
    const now = (await syncOrders()).find((o) => o.id === id) ?? sent;
    if (now.status === "filled") return { sent: true, ok: true, message: "Bought. It's in your journal.", record: now };
    if (now.status === "rejected" || now.status === "canceled") return { sent: true, ok: false, message: `Schwab didn't fill the order. ${now.message ?? ""}`.trim(), record: now };
    if (now.status === "unknown") return { sent: true, ok: false, message: UNCLEAR, record: now };
    return {
      sent: true, ok: true, record: now,
      message: d.type === "MARKET" ? "Order sent. You'll get a Telegram message when it fills." : "Order placed. It waits at Schwab until your price is reached, and you'll get a Telegram message when it fills.",
    };
  } catch (e) {
    console.error("[order]", e instanceof Error ? e.message : e);
    return { sent: true, ok: false, message: UNCLEAR, record };
  }
}

const UNCLEAR = "Schwab didn't confirm in time, so this order may or may not have gone through. Check your Schwab account before trying again.";
