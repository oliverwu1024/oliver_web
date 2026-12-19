import { leastShares, sharesFor, SMALLEST_USD, type OrderType } from "@/lib/schwab/order";
import { fmtMoney, fmtPrice, fmtQty } from "@/lib/portfolio/format";
import { whenInNewYork } from "./ui";

/** The buy form, and the sentence it adds up to. Everything here is only for show: the server checks and prices the order itself. */

export interface OrderForm {
  symbol: string;
  type: OrderType;
  by: "usd" | "shares";
  size: string;
  limit: string;
  stop: string;
  duration: "DAY" | "GTC";
  when: "now" | "later";
  /** New York wall clock, like 2026-12-16T09:35. */
  runAt: string;
  maxPrice: string;
  reason: string;
}

/** A price as someone would type it: cents above a dollar, four useful digits below. */
export const plainPrice = (v: number) => v.toFixed(v >= 1 ? 2 : Math.min(20, 3 - Math.floor(Math.log10(v))));

export const num = (s: string) => Number(s.replace(/[$,\s]/g, "")) || 0;

/** Shares and cost, as far as they can be known now. */
export function estimate(f: OrderForm, priceUsd: number) {
  const size = num(f.size);
  const own = f.type === "LIMIT" || f.type === "STOP_LIMIT" ? num(f.limit) : f.type === "STOP" ? num(f.stop) : 0;
  const each = f.type === "MARKET" ? priceUsd : own;
  if (f.by === "shares") return { shares: size, cost: size * each, each, toppedUp: false };
  const shares = each > 0 ? sharesFor(size, each) : 0;
  // Like the server: Schwab refuses a fractional order worth under $1, so a small one buys just enough more.
  if (size >= SMALLEST_USD && each > 0 && shares * each < SMALLEST_USD - 1e-9) {
    const more = leastShares(each);
    return { shares: more, cost: more * each, each, toppedUp: true };
  }
  return { shares, cost: size, each, toppedUp: false };
}

const count = (n: number) => `${fmtQty(n)} ${n === 1 ? "share" : "shares"}`;

export function orderSentence(f: OrderForm, priceUsd: number, runAt: number | null): string {
  const size = num(f.size);
  if (!f.symbol) return "Pick something to buy.";
  if (!(size > 0)) return `How much ${f.symbol} would you like?`;
  const what = `Buy ${f.by === "usd" ? fmtMoney(size).replace(/\.00$/, "") : count(size)} of ${f.symbol}`;
  const limit = num(f.limit);
  const stop = num(f.stop);
  let how: string;
  if (f.type === "MARKET") how = " at the market price";
  else if (f.type === "LIMIT") {
    if (!(limit > 0)) return `${what}. Set the most you'd pay for each share.`;
    how = ` when the price is ${fmtPrice(limit)} or lower`;
  } else {
    if (!(stop > 0)) return `${what}. Set the price it has to rise to first.`;
    if (f.type === "STOP_LIMIT" && !(limit > 0)) return `${what}. Set the most you'd pay for each share.`;
    how = ` once the price rises to ${fmtPrice(stop)}${f.type === "STOP_LIMIT" ? `, paying ${fmtPrice(limit)} at most` : ""}`;
  }
  const time = f.when === "now" ? (f.type === "MARKET" ? " now" : "") : runAt == null ? ", at a time you choose" : `, sent ${whenInNewYork(runAt)} New York time`;
  const soon = f.type === "LIMIT" && priceUsd > 0 && limit >= priceUsd;
  const wait = f.type === "MARKET" ? "" : soon ? " That's above today's price, so it may buy straight away." : f.duration === "GTC" ? " The order waits until then, or until you cancel it." : " The order ends at the close of that trading day.";
  const { shares, cost, toppedUp } = estimate(f, priceUsd);
  const topped = toppedUp ? ` (${fmtMoney(cost)}), just enough for Schwab's $1 minimum` : "";
  const about = f.by === "usd" ? (shares > 0 ? ` That is about ${count(shares)}${topped}.` : "") : cost > 0 ? ` That is about ${fmtMoney(cost)}.` : "";
  const cap = f.type === "MARKET" && f.when === "later" && num(f.maxPrice) > 0 ? ` It's skipped if the price is above ${fmtPrice(num(f.maxPrice))}.` : "";
  return `${what}${how}${time}.${wait}${about}${cap}`;
}

/** Why "Most you can" is less than the cash at Schwab. */
export const setAsideLine = (usd: number, orders: number) =>
  `${fmtMoney(usd)} of your cash is set aside for ${orders === 1 ? "1 scheduled order" : `${orders} scheduled orders`}, so it isn't counted in what you can spend.`;
