import "server-only";
import { getBrokerage } from "./brokerage";
import { accountHash, schwabGet, schwabPreviewOrder, signInExpiry } from "./oauth";
import {
  askPrice, buildBuy, lastPrice, dailyLimitUsd, orderLimitUsd, readPreview, regularSession, regularSessionOpen, reservedUsd, sizeOrder, spentToday,
  type BuyOrder, type Draft, type Session,
} from "./order";
import { loadOrders } from "./orders";
import { ordersEnabled } from "./place";

/** The checks every order passes, at review and again at the moment it is sent. Reads only. */

const quoteBody = (symbol: string) => schwabGet(`/marketdata/v1/quotes?symbols=${encodeURIComponent(symbol.replace(".", "/"))}&fields=quote`);
export const quote = async (symbol: string) => askPrice(await quoteBody(symbol), symbol);

const usd = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nyDate = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(t);

/** Regular session on the New York date of `t`. */
export const sessionOn = async (t: number): Promise<Session | null> =>
  regularSession(await schwabGet(`/marketdata/v1/markets?markets=equity&date=${nyDate(t)}`));

/** The current session if the market is open, otherwise the next one. */
export async function nextSession(now = Date.now()): Promise<Session | null> {
  for (let d = 0; d < 7; d++) {
    const s = await sessionOn(now + d * 86_400_000);
    if (s && s.end > now) return { start: s.start, end: s.end };
  }
  return null;
}

export interface Checked {
  shares: number;
  priceUsd: number;
  amountUsd: number;
  askUsd: number;
  order: BuyOrder;
  hash: string;
  notes: string[];
}

/**
 * Check a draft against live data. `later` is for reviewing a scheduled order:
 * cash and market hours are judged when it runs, so a shortfall is only a note.
 * Returns a reason to stop, or the exact order to send.
 */
export async function checkDraft(d: Draft, opts: { later?: boolean } = {}): Promise<{ stop: string } | Checked> {
  const stop = (reason: string) => ({ stop: reason });
  if (!ordersEnabled()) return stop("Buying is switched off.");
  const b = await getBrokerage();
  if (b.status === "expired" || b.status === "disconnected" || b.status === "off") return stop("Sign in to Schwab first.");
  if (b.status !== "ok" || !b.data) throw new Error("Schwab isn't responding"); // temporary

  const quoted = await quoteBody(d.symbol);
  const askUsd = askPrice(quoted, d.symbol);
  if (d.maxPriceUsd != null && askUsd > d.maxPriceUsd) {
    return stop(`${d.symbol} is at ${usd(askUsd)}, above the ${usd(d.maxPriceUsd)} you set as the most you'd pay.`);
  }
  if (d.stopUsd != null && d.stopUsd <= askUsd) {
    return stop(`A buy stop has to be above the current price (${usd(askUsd)}). To buy below it, use a limit order.`);
  }
  const { shares, priceUsd, amountUsd } = sizeOrder(d, askUsd, lastPrice(quoted, d.symbol));
  if (!(shares > 0)) return stop("That amount is too small for this stock.");
  if (amountUsd > orderLimitUsd()) return stop(`That comes to ${usd(amountUsd)}, over your limit of ${usd(orderLimitUsd())} per order.`);

  const orders = await loadOrders();
  if (!opts.later) {
    const left = Math.max(0, dailyLimitUsd() - spentToday(orders, Date.now()));
    if (amountUsd > left) return stop(`That's over your daily limit. You have ${usd(left)} left today.`);
  }
  const notes: string[] = [];
  const freeUsd = Math.max(0, b.data.cashUsd - reservedUsd(orders));
  const short = amountUsd > freeUsd;
  if (short && !opts.later) return stop(`That's more than your available Schwab cash (${usd(freeUsd)}).`);
  if (short) notes.push(`You have ${usd(freeUsd)} available now. Add at least ${usd(amountUsd - freeUsd)} before this runs, or it will be skipped.`);
  if (d.type === "MARKET" && !opts.later && !regularSessionOpen(await schwabGet("/marketdata/v1/markets?markets=equity"), Date.now())) {
    return stop("The US market is closed. Schedule this for when it opens, or use a limit order.");
  }
  if (d.limitUsd != null && d.type === "LIMIT" && d.limitUsd >= askUsd) {
    notes.push(`Your limit is at or above the current price (${usd(askUsd)}), so this may fill straight away.`);
  }

  const hash = await accountHash();
  const order = buildBuy(d, shares);
  const { status, body } = await schwabPreviewOrder(hash, order);
  if (status >= 500) throw new Error("Schwab isn't responding");
  const preview = readPreview(status, body);
  // With too little cash for a later order, Schwab's refusal is expected and tells us nothing more.
  if (preview.verdict !== "accepted" && !(opts.later && short)) return stop(`Schwab won't accept this: ${preview.messages.join(" ")}`);
  if (preview.verdict === "accepted") notes.push(...preview.messages);
  return { shares, priceUsd, amountUsd, askUsd, order, hash, notes };
}

/** A reason this time can't be used for a scheduled order, or null. */
export async function checkRunTime(runAt: number, now = Date.now()): Promise<string | null> {
  if (runAt < now + 60_000) return "Pick a time at least a minute from now.";
  if (runAt > now + 7 * 86_400_000) return "You can schedule up to 7 days ahead, because the Schwab login lasts 7 days.";
  const expires = await signInExpiry();
  if (!expires || expires < runAt + 30 * 60_000) return "Your Schwab login runs out before then. Sign in again on the Orders page, then schedule this.";
  const s = await sessionOn(runAt);
  if (!s) return "The US market is closed that day.";
  if (runAt < s.start || runAt > s.end - 5 * 60_000) return "Pick a time while the US market is open, and at least 5 minutes before it closes.";
  return null;
}
