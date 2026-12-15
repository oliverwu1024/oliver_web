import "server-only";
import type { BuyOrder } from "./order";
import { accessToken, assertAccountHash, SCHWAB_BASE } from "./oauth";

/**
 * THE ONLY CODE THAT SPENDS MONEY. Reached solely through submit.ts, for an
 * order the owner confirmed on the site: either right away or at the time they
 * chose (a test enforces this). Claude and the Telegram bot can't reach it.
 *
 * Off unless ORDERS_ENABLED=1, and never outside production.
 */
export const ordersEnabled = () => process.env.ORDERS_ENABLED?.trim() === "1" && process.env.NODE_ENV === "production";

export type PlaceResult =
  | { outcome: "placed"; schwabId: string | null }
  | { outcome: "refused"; status: number; body: unknown }
  /** Timed out or broke midway: it may or may not exist at Schwab. */
  | { outcome: "unknown" };

/** Send one order, once. Never retried: a repeat could buy twice. */
export async function placeBuy(hash: string, order: BuyOrder): Promise<PlaceResult> {
  if (!ordersEnabled()) throw new Error("Ordering is switched off");
  if (order.orderLegCollection.length !== 1 || order.orderLegCollection[0].instruction !== "BUY") throw new Error("Only single buys are allowed");
  assertAccountHash(hash);
  const token = await accessToken(); // before sending, so a sign-in problem can't leave an order in doubt

  let res: Response;
  try {
    res = await fetch(`${SCHWAB_BASE}/trader/v1/accounts/${hash}/orders`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(order),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { outcome: "unknown" };
  }
  if (res.ok) return { outcome: "placed", schwabId: res.headers.get("location")?.match(/\/orders\/(\d+)\/?$/)?.[1] ?? null };
  if (res.status >= 500) return { outcome: "unknown" };
  return { outcome: "refused", status: res.status, body: await res.json().catch(() => null) };
}

/** Ask Schwab to cancel an order. True if it agreed; the order may still have filled first. */
export async function cancelAtSchwab(hash: string, schwabId: string): Promise<boolean> {
  assertAccountHash(hash);
  if (!/^\d+$/.test(schwabId)) throw new Error("Unexpected order id");
  const res = await fetch(`${SCHWAB_BASE}/trader/v1/accounts/${hash}/orders/${schwabId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${await accessToken()}`, accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  return res.ok;
}
