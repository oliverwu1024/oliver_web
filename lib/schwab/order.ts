/** Stock order building and reply parsing. Pure. Buy only: there is no way to express a sale here. */

export const DEFAULT_LIMIT_USD = 1000;

function usdSetting(name: string): number {
  const raw = process.env[name]?.trim();
  const v = Number(raw);
  return raw && Number.isFinite(v) && v >= 0 ? v : DEFAULT_LIMIT_USD;
}
/** Most a single order may cost. */
export const orderLimitUsd = () => usdSetting("ORDER_MAX_USD");
/** Most that can be ordered in one New York trading day. */
export const dailyLimitUsd = () => usdSetting("ORDER_DAILY_MAX_USD");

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

export interface BuyOrder {
  orderType: OrderType;
  session: "NORMAL";
  duration: "DAY" | "GOOD_TILL_CANCEL";
  price?: string;
  stopPrice?: string;
  orderStrategyType: "SINGLE";
  orderLegCollection: [{ instruction: "BUY"; quantity: number; instrument: { symbol: string; assetType: "EQUITY" } }];
}

const priceText = (v: number) => v.toFixed(v >= 1 ? 2 : 4);

export function buildBuy(d: Pick<Draft, "symbol" | "type" | "limitUsd" | "stopUsd" | "duration">, shares: number): BuyOrder {
  return {
    orderType: d.type,
    session: "NORMAL",
    duration: d.duration === "GTC" ? "GOOD_TILL_CANCEL" : "DAY",
    ...(d.limitUsd != null ? { price: priceText(d.limitUsd) } : {}),
    ...(d.stopUsd != null ? { stopPrice: priceText(d.stopUsd) } : {}),
    orderStrategyType: "SINGLE",
    orderLegCollection: [{ instruction: "BUY", quantity: shares, instrument: { symbol: d.symbol.replace(".", "/"), assetType: "EQUITY" } }],
  };
}

/** The least Schwab takes for a fractional order, in dollars at its own price. */
export const SMALLEST_USD = 1;
/** The fewest shares, to 4 decimals, worth at least SMALLEST_USD at this price. */
export const leastShares = (priceUsd: number) => Math.ceil((SMALLEST_USD / priceUsd) * 10_000 - 1e-6) / 10_000;

/** Roughly what a draft costs without a live price: the dollars, or the shares at their own price. A market order for shares has none, so it counts for nothing here. */
export const plannedUsd = (d: Draft) => (d.by === "usd" ? Math.max(d.size, SMALLEST_USD) : d.size * (d.limitUsd ?? d.stopUsd ?? 0));

/** A scheduled order, as far as its cost goes. `amountUsd` is what the review estimated; older ones don't have it. */
export interface Planned { draft: Draft; amountUsd?: number }

const planned = (s: Planned) => s.amountUsd ?? plannedUsd(s.draft);

/** Cash the scheduled orders will need, so it isn't offered to anything else. */
export const setAside = (list: Planned[]) => list.reduce((a, s) => a + planned(s), 0);

/** What is scheduled for the New York trading day of `t`. */
export const setAsideOn = (list: Planned[], t: number) =>
  setAside(list.filter((s) => s.draft.runAt != null && nyDay(s.draft.runAt) === nyDay(t)));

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

export interface PreviewResult {
  verdict: "accepted" | "refused";
  messages: string[];
}

/** Every human-readable message in the reply, wherever Schwab put it. */
function messagesIn(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => (typeof x === "string" ? out.push(x) : messagesIn(x, out)));
  else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === "string" && /^(message|activityMessage|detail|title|error|error_description)$/i.test(k)) out.push(x);
      else messagesIn(x, /^(errors|rejects|warns|alerts|reviews)$/i.test(k) || !Array.isArray(x) || x.some((y) => typeof y !== "string") ? out : []);
    }
  }
  return out;
}

/**
 * Accepted only on a success status with a JSON reply that lists no rejects.
 * Anything unfamiliar counts as refused, so we never claim support by mistake.
 */
export function readPreview(status: number, body: unknown): PreviewResult {
  const rejects: unknown[] = [];
  const find = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(find);
    else if (isObj(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (/^rejects$/i.test(k) && Array.isArray(x)) rejects.push(...x);
        else find(x);
      }
    }
  };
  find(body);
  const clean = redact(body);
  const ok = status >= 200 && status < 300 && isObj(body) && Object.keys(body).length > 0 && rejects.length === 0;
  const messages = [...new Set(messagesIn(clean).map((m) => m.trim()).filter(Boolean))].slice(0, 8);
  return {
    verdict: ok ? "accepted" : "refused",
    messages: messages.length || ok ? messages : [`Schwab responded ${status}`],
  };
}

export interface Session {
  start: number;
  end: number;
}

/** Regular trading hours in a market-calendar reply, or null on a holiday or weekend. */
export function regularSession(body: unknown): (Session & { isOpen: boolean }) | null {
  const equity = isObj(body) ? body.equity : undefined;
  if (!isObj(equity)) return null;
  for (const m of Object.values(equity)) {
    if (!isObj(m) || !isObj(m.sessionHours) || !Array.isArray(m.sessionHours.regularMarket)) continue;
    for (const w of m.sessionHours.regularMarket) {
      const start = isObj(w) ? Date.parse(String(w.start)) : NaN;
      const end = isObj(w) ? Date.parse(String(w.end)) : NaN;
      if (start < end) return { start, end, isOpen: m.isOpen === true };
    }
  }
  return null;
}

/** True only if Schwab says the regular session is open at this moment (covers holidays and early closes). */
export function regularSessionOpen(body: unknown, now: number): boolean {
  const s = regularSession(body);
  return !!s && s.isOpen && s.start <= now && now < s.end;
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

const nyDay = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(t);

/** Dollars already committed today. An order with an unclear outcome counts as placed. */
export const spentToday = (orders: OrderRecord[], now: number) =>
  orders
    .filter((o) => nyDay(o.placedAt) === nyDay(now) && (isOpenOrder(o) || o.filledShares > 0))
    .reduce((a, o) => a + o.amountUsd, 0);

/** Cash already promised to orders that are still waiting. */
export const reservedUsd = (orders: OrderRecord[]) =>
  orders.filter(isOpenOrder).reduce((a, o) => a + o.amountUsd * (1 - Math.min(1, o.filledShares / o.shares)), 0);

export interface SchwabOrder {
  schwabId: string;
  symbol: string;
  shares: number;
  enteredAt: number;
  status: OrderStatus;
  filledShares: number;
  fillPriceUsd: number | null;
  message?: string;
}

/** Read GET …/orders/{id}. Null if it isn't a recognisable single-leg buy. */
export function readOrder(body: unknown): SchwabOrder | null {
  if (!isObj(body)) return null;
  const leg = Array.isArray(body.orderLegCollection) ? body.orderLegCollection[0] : undefined;
  const symbol = isObj(leg) && isObj(leg.instrument) ? leg.instrument.symbol : undefined;
  const id = body.orderId;
  if (!isObj(leg) || leg.instruction !== "BUY" || typeof leg.quantity !== "number" || typeof symbol !== "string") return null;
  if (typeof id !== "number" && typeof id !== "string") return null;

  const raw = String(body.status);
  const filledShares = typeof body.filledQuantity === "number" ? body.filledQuantity : 0;
  const status: OrderStatus =
    raw === "FILLED" ? "filled" : raw === "REJECTED" ? "rejected" : raw === "CANCELED" || raw === "EXPIRED" || raw === "REPLACED" ? "canceled" : "working";

  let qty = 0;
  let cost = 0;
  for (const a of Array.isArray(body.orderActivityCollection) ? body.orderActivityCollection : []) {
    for (const e of isObj(a) && Array.isArray(a.executionLegs) ? a.executionLegs : []) {
      if (isObj(e) && typeof e.quantity === "number" && typeof e.price === "number") {
        qty += e.quantity;
        cost += e.quantity * e.price;
      }
    }
  }
  return {
    schwabId: String(id),
    symbol: symbol.replace("/", "."),
    shares: leg.quantity,
    enteredAt: Date.parse(String(body.enteredTime)),
    status,
    filledShares,
    fillPriceUsd: qty > 0 ? cost / qty : null,
    ...(typeof body.statusDescription === "string" && body.statusDescription ? { message: String(redact(body.statusDescription)).slice(0, 300) } : {}),
  };
}
