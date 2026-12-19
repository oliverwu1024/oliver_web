"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { loadInsights } from "@/lib/analysis/load";
import { radar, type BuyLevel, type RadarFlag, type RadarLabel } from "@/lib/analysis/radar";
import { getDailyCandles } from "@/lib/market/daily";
import { localStamp, zonedToUtc, ORDER_TZ } from "@/lib/market/zoned";
import { isOwner } from "@/lib/portfolio/access";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { checkDraft, checkRunTime } from "@/lib/schwab/checks";
import { accountHash } from "@/lib/schwab/oauth";
import { parseDraft, parseSymbol, type Draft } from "@/lib/schwab/order";
import { loadOrders, syncOrders } from "@/lib/schwab/orders";
import { cancelAtSchwab } from "@/lib/schwab/place";
import { addScheduled, MAX_SCHEDULED, takeScheduled } from "@/lib/schwab/scheduled-store";
import { submitOrder } from "@/lib/schwab/submit";

/**
 * Buying happens in two owner-only steps. reviewBuy checks everything and
 * stores a short-lived ticket on the server; confirmBuy re-checks it and sends
 * or schedules that exact ticket. The browser only ever holds the ticket's id,
 * so nothing it sends can change what is bought.
 */

const TICKET_DOC = "order-ticket";
const TICKET_MS = 90_000;
const MAX_PRICE_RISE = 1.005;

interface Ticket {
  id: string;
  draft: Draft;
  shares: number;
  priceUsd: number;
  amountUsd: number;
  askUsd: number;
  expires: number;
}

export type ReviewState = { step: "form"; message?: string } | { step: "review"; ticket: Ticket; notes: string[] };
export type ConfirmState = { done: boolean; ok: boolean; message: string };

const failed = (e: unknown) => {
  console.error("[order]", e instanceof Error ? e.message : e);
  return e instanceof Error ? `${e.message}.` : "Something went wrong.";
};

const FIELDS = ["symbol", "type", "by", "size", "limit", "stop", "duration", "maxPrice", "reason"];

export async function reviewBuy(_: ReviewState, fd: FormData): Promise<ReviewState> {
  if (!(await isOwner())) return { step: "form", message: "Not found." };
  const stop = (message: string): ReviewState => ({ step: "form", message });
  try {
    let runAt: number | null = null;
    if (fd.get("when") === "later") {
      runAt = zonedToUtc(String(fd.get("runAt") ?? "").slice(0, 16), ORDER_TZ);
      if (runAt == null) return stop("Pick a date and time.");
    }
    const draft = parseDraft(Object.fromEntries(FIELDS.map((k) => [k, String(fd.get(k) ?? "").slice(0, 1000)])), runAt);
    if (typeof draft === "string") return stop(draft);
    if (runAt != null) {
      const why = await checkRunTime(runAt);
      if (why) return stop(why);
    }
    const c = await checkDraft(draft, { later: runAt != null });
    if ("stop" in c) return stop(c.stop);

    const ticket: Ticket = {
      id: randomUUID(), draft, shares: c.shares, priceUsd: c.priceUsd, amountUsd: c.amountUsd, askUsd: c.askUsd, expires: Date.now() + TICKET_MS,
    };
    await writeEncrypted(TICKET_DOC, ticket);
    return { step: "review", ticket, notes: c.notes };
  } catch (e) {
    return stop(failed(e));
  }
}

export async function confirmBuy(ticketId: string): Promise<ConfirmState> {
  const stop = (message: string): ConfirmState => ({ done: false, ok: false, message });
  if (!(await isOwner())) return stop("Not found.");
  let sending = false;
  try {
    const t = await readEncrypted<Ticket>(TICKET_DOC);
    if (!t || t.id !== ticketId || Date.now() > t.expires) return stop("This review has expired. Nothing was bought. Review it again.");

    if (t.draft.runAt != null) {
      const why = await checkRunTime(t.draft.runAt);
      if (why) return stop(why);
      const c = await checkDraft(t.draft, { later: true });
      if ("stop" in c) return stop(c.stop);
      if (!(await addScheduled({ id: t.id, draft: { ...t.draft, runAt: t.draft.runAt }, createdAt: Date.now(), amountUsd: t.amountUsd }))) {
        return stop(`You can have up to ${MAX_SCHEDULED} scheduled orders.`);
      }
      revalidatePath("/portfolio", "layout");
      return { done: true, ok: true, message: `Scheduled for ${localStamp(t.draft.runAt, ORDER_TZ).replace("T", " at ")} New York time. You'll get a Telegram message either way.` };
    }

    const c = await checkDraft(t.draft);
    if ("stop" in c) return stop(`${c.stop} Nothing was bought.`);
    if (t.draft.type === "MARKET" && c.askUsd > t.askUsd * MAX_PRICE_RISE) {
      return stop("The price has risen since you reviewed this. Nothing was bought. Review it again.");
    }
    sending = true;
    const r = await submitOrder(t.id, t.draft, c);
    if (!r.sent) return stop("This order was already sent. Check your orders below.");
    revalidatePath("/portfolio", "layout");
    return { done: true, ok: r.ok, message: r.message };
  } catch (e) {
    const message = failed(e);
    if (!sending) return stop(`${message} Nothing was bought.`);
    revalidatePath("/portfolio", "layout");
    return { done: true, ok: false, message: "Something went wrong while sending. Check your Schwab account before trying again." };
  }
}

/** Take a scheduled order off the list before it runs. */
export async function cancelScheduled(id: string): Promise<ConfirmState> {
  if (!(await isOwner())) return { done: false, ok: false, message: "Not found." };
  const ok = await takeScheduled(String(id)).catch(() => false);
  revalidatePath("/portfolio", "layout");
  return ok ? { done: true, ok, message: "Cancelled." } : { done: false, ok, message: "It's no longer on the list. It may have just been sent." };
}

/** Cancel an order waiting at Schwab. */
export async function cancelOrder(id: string): Promise<ConfirmState> {
  if (!(await isOwner())) return { done: false, ok: false, message: "Not found." };
  try {
    const o = (await loadOrders()).find((x) => x.id === String(id));
    if (!o?.schwabId || o.status !== "working") return { done: false, ok: false, message: "This order can't be cancelled from here." };
    const ok = await cancelAtSchwab(await accountHash(), o.schwabId);
    await syncOrders();
    revalidatePath("/portfolio", "layout");
    return ok ? { done: true, ok, message: "Cancellation sent to Schwab." } : { done: false, ok, message: "Schwab couldn't cancel it. It may have just filled." };
  } catch (e) {
    return { done: false, ok: false, message: failed(e) };
  }
}

export interface StockInfo {
  symbol: string;
  name: string;
  priceUsd: number;
  changePct: number | null;
  closes: number[];
  dip: { score: number; label: RadarLabel; flags: RadarFlag[]; levels: BuyLevel[] } | null;
  held: { shares: number; avgUsd: number | null; valueUsd: number } | null;
  portfolioUsd: number;
  targetPct: number | null;
}

/** Everything the buy screen shows about a stock. Owner only; places nothing. */
export async function lookupStock(raw: string): Promise<StockInfo | { error: string }> {
  if (!(await isOwner())) return { error: "Not found." };
  const symbol = parseSymbol(String(raw));
  if (!symbol) return { error: "Enter a US stock or ETF ticker, like VOO." };
  try {
    const [{ candles }, b, d] = await Promise.all([getDailyCandles("stock", symbol), getBrokerage(), loadInsights({ maxAgeMs: 30 * 60_000 })]);
    const last = candles[candles.length - 1];
    const prev = candles[candles.length - 2];
    const dip = radar(candles);
    const pos = b.data?.positions.find((p) => p.symbol === symbol);
    return {
      symbol,
      name: pos?.name ?? symbol,
      priceUsd: last.c,
      changePct: prev ? (last.c / prev.c - 1) * 100 : null,
      closes: candles.slice(-126).map((c) => c.c),
      dip: dip && { score: dip.score, label: dip.label, flags: dip.flags, levels: dip.levels },
      held: pos ? { shares: pos.qty, avgUsd: pos.avgUsd, valueUsd: pos.valueUsd } : null,
      portfolioUsd: d.totalUsd,
      targetPct: d.targets[symbol] ?? null,
    };
  } catch {
    return { error: `Couldn't load ${symbol}. Check the ticker.` };
  }
}
