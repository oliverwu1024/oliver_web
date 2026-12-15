import "server-only";
import { logFill } from "@/lib/journal/store";
import { fmtMoney, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { claimOnce, withLock } from "@/lib/portfolio/once";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { melbourneDate } from "@/lib/portfolio/snapshots";
import { sendToOwner, telegramConfigured } from "@/lib/telegram/api";
import { accountHash, schwabGet } from "./oauth";
import { isOpenOrder, readOrder, type OrderRecord, type SchwabOrder } from "./order";

/** History of orders placed here, and following them until they fill. Reads only; placing is in place.ts. */

const DOC = "orders";
const KEEP = 200;
const MINUTE = 60_000;

export async function loadOrders(): Promise<OrderRecord[]> {
  const o = await readEncrypted<OrderRecord[]>(DOC);
  return Array.isArray(o) ? o : [];
}

export const putOrder = (record: OrderRecord): Promise<void> =>
  withLock("orders", async () => {
    const rest = (await loadOrders()).filter((o) => o.id !== record.id);
    const sorted = [record, ...rest].sort((x, y) => y.placedAt - x.placedAt);
    // Never trim an order that is still open, however old.
    await writeEncrypted(DOC, sorted.filter((o, i) => i < KEEP || isOpenOrder(o)));
  });

/** Find an order whose id we never received, by what it was and when. */
async function findLost(hash: string, o: OrderRecord, taken: Set<string>): Promise<SchwabOrder | null> {
  const iso = (t: number) => new Date(t).toISOString();
  const q = new URLSearchParams({ fromEnteredTime: iso(o.placedAt - 5 * MINUTE), toEnteredTime: iso(o.placedAt + 10 * MINUTE) });
  const list = await schwabGet(`/trader/v1/accounts/${hash}/orders?${q}`);
  if (!Array.isArray(list)) throw new Error("Unexpected order list from Schwab");
  return (
    list
      .map(readOrder)
      .find((s) => s && !taken.has(s.schwabId) && s.symbol === o.symbol && s.shares === o.shares && Math.abs(s.enteredAt - o.placedAt) < 2 * MINUTE) ?? null
  );
}

async function onSettled(o: OrderRecord): Promise<void> {
  if (o.filledShares > 0) {
    const priceUsd = o.fillPriceUsd ?? o.estPriceUsd;
    await logFill(o.id, { date: melbourneDate(new Date(o.placedAt)), symbol: o.symbol, qty: o.filledShares, priceUsd, reason: o.reason });
  }
  if (!telegramConfigured() || !(await claimOnce(`order-message:${o.id}`))) return;
  const text =
    o.filledShares > 0
      ? `✅ **Bought ${fmtQty(o.filledShares)} ${o.symbol}** at ${fmtPrice(o.fillPriceUsd ?? o.estPriceUsd)} (${fmtMoney(o.filledShares * (o.fillPriceUsd ?? o.estPriceUsd))}). It's in your journal.`
      : `❌ **Your ${o.symbol} order didn't go through** (${o.status.replace("-", " ")}).${o.message ? ` ${o.message}` : ""}`;
  await sendToOwner(text, { link: { text: "Open orders", path: "/desk?page=orders" } }).catch((e) => console.warn("[orders]", e instanceof Error ? e.message : e));
}

/** Update every order that hasn't settled. Safe to run as often as you like. */
export async function syncOrders(now = Date.now()): Promise<OrderRecord[]> {
  const all = await loadOrders();
  const open = all.filter(isOpenOrder);
  if (!open.length) return all;
  let hash: string;
  try {
    hash = await accountHash();
  } catch (e) {
    console.warn("[orders]", e instanceof Error ? e.message : e);
    return all;
  }
  const taken = new Set(all.flatMap((o) => (o.schwabId ? [o.schwabId] : [])));
  for (const o of open) {
    try {
      const found = o.schwabId ? readOrder(await schwabGet(`/trader/v1/accounts/${hash}/orders/${encodeURIComponent(o.schwabId)}`)) : await findLost(hash, o, taken);
      let next: OrderRecord;
      if (found) {
        taken.add(found.schwabId);
        next = { ...o, schwabId: found.schwabId, status: found.status, filledShares: found.filledShares, fillPriceUsd: found.fillPriceUsd, message: found.message };
      } else if (!o.schwabId && now - o.placedAt > 15 * MINUTE) {
        next = { ...o, status: "not-placed", message: "Schwab has no record of this order." };
      } else continue;
      if (!isOpenOrder(next)) await onSettled(next); // before saving: if this fails, the next sync tries again
      await putOrder(next);
    } catch (e) {
      console.warn("[orders]", e instanceof Error ? e.message : e);
    }
  }
  return loadOrders();
}
