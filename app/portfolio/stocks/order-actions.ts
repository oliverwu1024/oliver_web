"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { isOwner } from "@/lib/portfolio/access";
import { claimOnce } from "@/lib/portfolio/once";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { accountHash, schwabGet, schwabPreviewOrder } from "@/lib/schwab/oauth";
import {
  askPrice, dailyLimitUsd, marketBuy, orderLimitUsd, parseOrderInput, readPreview, regularSessionOpen, sharesFor, spentToday,
  type OrderRecord,
} from "@/lib/schwab/order";
import { loadOrders, putOrder, syncOrders } from "@/lib/schwab/orders";
import { ordersEnabled, placeBuy } from "@/lib/schwab/place";

/**
 * Buying happens in two owner-only steps. reviewBuy checks everything and
 * stores a short-lived ticket on the server; confirmBuy re-checks it and sends
 * that exact ticket. The browser only ever holds the ticket's id, so nothing
 * it sends can change what is bought.
 */

const TICKET_DOC = "order-ticket";
const TICKET_MS = 90_000;
const MAX_PRICE_RISE = 1.005;

interface Ticket {
  id: string;
  symbol: string;
  shares: number;
  amountUsd: number;
  priceUsd: number;
  reason: string;
  expires: number;
}

export type ReviewState =
  | { step: "form"; message?: string }
  | { step: "review"; ticket: Omit<Ticket, "reason">; notes: string[] };
export type ConfirmState = { done: boolean; ok: boolean; message: string };

const quote = async (symbol: string) =>
  askPrice(await schwabGet(`/marketdata/v1/quotes?symbols=${encodeURIComponent(symbol.replace(".", "/"))}&fields=quote`), symbol);

/** Everything that must hold both at review and at the moment of buying. Returns a reason to stop, or null. */
async function blocker(amountUsd: number): Promise<string | null> {
  if (!ordersEnabled()) return "Buying is switched off.";
  const b = await getBrokerage();
  if (b.status !== "ok" || !b.data) return "Sign in to Schwab first.";
  if (amountUsd > orderLimitUsd()) return `That's over your limit of $${orderLimitUsd()} per order.`;
  if (amountUsd > b.data.cashUsd) return "That's more than the cash in your Schwab account.";
  const left = dailyLimitUsd() - spentToday(await loadOrders(), Date.now());
  if (amountUsd > left) return `That's over your daily limit. You have $${Math.max(0, left).toFixed(2)} left today.`;
  if (!regularSessionOpen(await schwabGet("/marketdata/v1/markets?markets=equity"), Date.now())) {
    return "The US market is closed. Market orders are only sent while it's open.";
  }
  return null;
}

const failed = (e: unknown) => {
  console.error("[order]", e instanceof Error ? e.message : e);
  return e instanceof Error ? `${e.message}.` : "Something went wrong.";
};

export async function reviewBuy(_: ReviewState, fd: FormData): Promise<ReviewState> {
  if (!(await isOwner())) return { step: "form", message: "Not found." };
  const field = (k: string, max: number) => String(fd.get(k) ?? "").trim().slice(0, max);
  const input = parseOrderInput({ symbol: field("symbol", 20), amount: field("amount", 20) }, orderLimitUsd(), Infinity);
  if (typeof input === "string") return { step: "form", message: input };
  try {
    const { symbol, amountUsd } = input;
    const stop = await blocker(amountUsd);
    if (stop) return { step: "form", message: stop };

    const priceUsd = await quote(symbol);
    const shares = sharesFor(amountUsd, priceUsd);
    if (!(shares > 0)) return { step: "form", message: "That amount is too small for this stock." };
    const { status, body } = await schwabPreviewOrder(await accountHash(), marketBuy(symbol, shares));
    const preview = readPreview(status, body);
    if (preview.verdict !== "accepted") return { step: "form", message: `Schwab won't accept this: ${preview.messages.join(" ")}` };

    const ticket: Ticket = { id: randomUUID(), symbol, shares, amountUsd, priceUsd, reason: field("reason", 1000), expires: Date.now() + TICKET_MS };
    await writeEncrypted(TICKET_DOC, ticket);
    return { step: "review", ticket: { id: ticket.id, symbol, shares, amountUsd, priceUsd, expires: ticket.expires }, notes: preview.messages };
  } catch (e) {
    return { step: "form", message: failed(e) };
  }
}

export async function confirmBuy(ticketId: string): Promise<ConfirmState> {
  const stop = (message: string): ConfirmState => ({ done: false, ok: false, message });
  if (!(await isOwner())) return stop("Not found.");
  let record: OrderRecord | null = null;
  try {
    const t = await readEncrypted<Ticket>(TICKET_DOC);
    if (!t || t.id !== ticketId || Date.now() > t.expires) return stop("This review has expired. Nothing was bought. Review it again.");
    const reason = await blocker(t.amountUsd);
    if (reason) return stop(reason);
    if ((await quote(t.symbol)) > t.priceUsd * MAX_PRICE_RISE) return stop("The price has risen since you reviewed this. Nothing was bought. Review it again.");
    const hash = await accountHash();
    // Last step before money moves: a ticket can be used once, even by two clicks at the same instant.
    if (!(await claimOnce(`order:${t.id}`))) return stop("This order was already sent. Check your orders below.");

    record = {
      id: t.id, schwabId: null, symbol: t.symbol, shares: t.shares, amountUsd: t.amountUsd, estPriceUsd: t.priceUsd, reason: t.reason,
      placedAt: Date.now(), status: "submitting", filledShares: 0, fillPriceUsd: null,
    };
    await putOrder(record); // saved first, so an order can never exist that we have no trace of
    const r = await placeBuy(hash, marketBuy(t.symbol, t.shares));

    if (r.outcome === "refused") {
      const why = readPreview(r.status, r.body).messages.join(" ");
      await putOrder({ ...record, status: "rejected", message: why });
      revalidatePath("/portfolio", "layout");
      return { done: true, ok: false, message: `Schwab refused the order: ${why}` };
    }
    await putOrder({ ...record, schwabId: r.outcome === "placed" ? r.schwabId : null, status: r.outcome === "placed" ? "working" : "unknown" });
    await new Promise((res) => setTimeout(res, 1500)); // market orders usually fill at once
    const now = (await syncOrders()).find((o) => o.id === t.id);
    revalidatePath("/portfolio", "layout");
    if (now?.status === "filled") return { done: true, ok: true, message: "Bought. It's in your journal." };
    if (r.outcome === "unknown" && now?.status === "unknown") {
      return { done: true, ok: false, message: "Schwab didn't answer in time, so this order may or may not have gone through. Check your Schwab account before trying again." };
    }
    return { done: true, ok: true, message: "Order sent. You'll get a Telegram message when it fills." };
  } catch (e) {
    const message = failed(e);
    if (!record) return stop(`${message} Nothing was bought.`);
    revalidatePath("/portfolio", "layout");
    return { done: true, ok: false, message: "Something went wrong after the order was sent. Check your Schwab account before trying again." };
  }
}
