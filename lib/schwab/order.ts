/** Stock orders as the Buy page and the demo build them, and what the site records of each. Pure. Buy only: there is no way to express a sale here. */

export const ORDER_TYPES = ["MARKET", "LIMIT", "STOP", "STOP_LIMIT"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const ORDER_TYPE_LABEL: Record<OrderType, string> = { MARKET: "Market", LIMIT: "Limit", STOP: "Stop", STOP_LIMIT: "Stop limit" };

/** What the owner asked for, before any live price is involved. */
export interface Draft {
  symbol: string;
  type: OrderType;
  /** Size in dollars (turned into shares at the live or limit price) or in shares. */
  by: "usd" | "shares";
  size: number;
  limitUsd: number | null;
  stopUsd: number | null;
  /** Until the end of the day, or good till cancelled. Market orders are always DAY. */
  duration: "DAY" | "GTC";
  /** When to send it, ms; null = now. */
  runAt: number | null;
  /** Scheduled market orders only, optional: skip if the price is above this. null = buy at any price. */
  maxPriceUsd: number | null;
  reason: string;
}

const decimal = (raw: string | undefined, places: number) => {
  const t = (raw ?? "").trim().replace(/^\$/, "").replace(/,/g, "");
  return new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(t) ? Number(t) : NaN;
};

export function parseSymbol(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  return /^[A-Z][A-Z0-9]{0,5}(\.[A-Z])?$/.test(s) ? s : null;
}

/** Validate a submitted form. Returns a message when something is wrong. */
export function parseDraft(raw: Record<string, string | undefined>, runAt: number | null): Draft | string {
  const symbol = parseSymbol(raw.symbol ?? "");
  if (!symbol) return "Enter a US stock or ETF ticker, like VOO.";
  const type = ORDER_TYPES.find((t) => t === raw.type);
  if (!type) return "Pick an order type.";
  if (raw.by !== "usd" && raw.by !== "shares") return "Choose dollars or shares.";
  const size = decimal(raw.size, raw.by === "usd" ? 2 : 4);
  if (raw.by === "usd" && !(size >= 1)) return "Enter an amount of at least $1.";
  if (raw.by === "shares" && !(size > 0)) return "Enter how many shares, with up to 4 decimals.";

  const price = (v: string | undefined) => decimal(v, 4);
  let limitUsd: number | null = null;
  let stopUsd: number | null = null;
  if (type === "LIMIT" || type === "STOP_LIMIT") {
    limitUsd = price(raw.limit);
    if (!(limitUsd > 0)) return "Enter a limit price.";
    if (limitUsd >= 1 && limitUsd !== Math.round(limitUsd * 100) / 100) return "Prices of $1 or more can only have 2 decimals.";
  }
  if (type === "STOP" || type === "STOP_LIMIT") {
    stopUsd = price(raw.stop);
    if (!(stopUsd > 0)) return "Enter a stop price.";
    if (stopUsd >= 1 && stopUsd !== Math.round(stopUsd * 100) / 100) return "Prices of $1 or more can only have 2 decimals.";
  }
  if (limitUsd != null && stopUsd != null && limitUsd < stopUsd) return "The limit should be at or above the stop, or the order may never fill.";

  let maxPriceUsd: number | null = null;
  if (runAt != null && type === "MARKET" && raw.maxPrice?.trim()) {
    maxPriceUsd = price(raw.maxPrice);
    if (!(maxPriceUsd > 0)) return "Enter a valid highest price, or leave it empty.";
  }
  return {
    symbol, type, by: raw.by, size, limitUsd, stopUsd, runAt, maxPriceUsd,
    duration: type !== "MARKET" && raw.duration === "GTC" ? "GTC" : "DAY",
    reason: (raw.reason ?? "").trim().slice(0, 1000),
  };
}

/** Shares for a dollar amount, rounded down to 4 decimals so the cost never goes over it. */
export const sharesFor = (amountUsd: number, priceUsd: number) => Math.floor((amountUsd / priceUsd) * 10_000 + 1e-6) / 10_000;

/** The least Schwab takes for a fractional order, in dollars at its own price. */
export const SMALLEST_USD = 1;
/** The fewest shares, to 4 decimals, worth at least SMALLEST_USD at this price. */
export const leastShares = (priceUsd: number) => Math.ceil((SMALLEST_USD / priceUsd) * 10_000 - 1e-6) / 10_000;

export interface Size { shares: number; priceUsd: number; amountUsd: number; toppedUp: boolean }

/**
 * Shares and expected cost at today's price. Limit and stop orders are sized at their own price.
 * Schwab values a market order at the last trade, which can be under the ask, so a dollar order
 * that rounds down to under $1 at the lower of the two buys just enough more to reach it.
 */
export function sizeOrder(d: Draft, askUsd: number, lastUsd?: number | null): Size {
  const priceUsd = d.limitUsd ?? d.stopUsd ?? askUsd;
  const of = (shares: number, toppedUp: boolean): Size => ({ shares, priceUsd, amountUsd: Math.round(shares * priceUsd * 100) / 100, toppedUp });
  if (d.by === "shares") return of(d.size, false);
  const shares = sharesFor(d.size, priceUsd);
  const valuedAt = d.type === "MARKET" && lastUsd != null && lastUsd > 0 ? Math.min(lastUsd, askUsd) : priceUsd;
  return shares * valuedAt < SMALLEST_USD - 1e-9 ? of(leastShares(valuedAt), true) : of(shares, false);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The last trade, which is what Schwab values a market order at. */
export function lastPrice(body: unknown, symbol: string): number | null {
  const entry = isObj(body) ? body[symbol.replace(".", "/")] : undefined;
  const v = isObj(entry) && isObj(entry.quote) ? entry.quote.lastPrice : undefined;
  return typeof v === "number" && v > 0 ? v : null;
}

/** Price a market buy would roughly pay: the ask, or the last trade when there is no ask (market closed). */
export function askPrice(body: unknown, symbol: string): number {
  const entry = isObj(body) ? body[symbol.replace(".", "/")] : undefined;
  const q = isObj(entry) && isObj(entry.quote) ? entry.quote : {};
  for (const v of [q.askPrice, q.lastPrice]) if (typeof v === "number" && v > 0) return v;
  throw new Error(`Schwab has no price for ${symbol}`);
}

/** Copy of a reply that is safe to show: account identifiers removed. */
export function redact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redact);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /account|hash|userid|customer/i.test(k) && !isObj(x) && !Array.isArray(x) ? "[hidden]" : redact(x)]));
  if (typeof v === "string") return v.replace(/\b\d{8,}\b/g, "[hidden]").replace(/\b[0-9A-F]{32,}\b/gi, "[hidden]");
  return v;
}

export interface Session {
  start: number;
  end: number;
}

export type OrderStatus = "submitting" | "unknown" | "working" | "filled" | "rejected" | "canceled" | "not-placed";

/** One order placed from this site. */
export interface OrderRecord {
  id: string;
  /** Schwab's id, once known. */
  schwabId: string | null;
  symbol: string;
  type?: OrderType;
  duration?: "DAY" | "GTC";
  shares: number;
  amountUsd: number;
  estPriceUsd: number;
  reason: string;
  placedAt: number;
  status: OrderStatus;
  filledShares: number;
  fillPriceUsd: number | null;
  message?: string;
}

export const isOpenOrder = (o: OrderRecord) => o.status === "submitting" || o.status === "unknown" || o.status === "working";

/** Cash already promised to orders that are still waiting. */
export const reservedUsd = (orders: OrderRecord[]) =>
  orders.filter(isOpenOrder).reduce((a, o) => a + o.amountUsd * (1 - Math.min(1, o.filledShares / o.shares)), 0);
