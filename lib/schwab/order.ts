/** Stock order building and preview parsing. Pure. Buy only: there is no way to express a sale here. */

export const DEFAULT_LIMIT_USD = 1000;

/** Most a single order may cost; ORDER_MAX_USD overrides the default. */
export function orderLimitUsd(): number {
  const raw = process.env.ORDER_MAX_USD?.trim();
  const v = Number(raw);
  return raw && Number.isFinite(v) && v >= 0 ? v : DEFAULT_LIMIT_USD;
}

export function parseOrderInput(raw: { symbol: string; amount: string }, limitUsd: number, cashUsd: number): { symbol: string; amountUsd: number } | string {
  const symbol = raw.symbol.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{0,5}(\.[A-Z])?$/.test(symbol)) return "Enter a US stock or ETF ticker, like VOO.";
  const text = raw.amount.trim().replace(/^\$/, "").replace(/,/g, "");
  const amountUsd = /^\d+(\.\d{1,2})?$/.test(text) ? Number(text) : NaN;
  if (!(amountUsd >= 1)) return "Enter an amount of at least $1.";
  if (amountUsd > limitUsd) return `That's over your limit of $${limitUsd} per order.`;
  if (amountUsd > cashUsd) return "That's more than the cash in your Schwab account.";
  return { symbol, amountUsd };
}

/** Shares for a dollar amount, rounded down to 4 decimals so the cost never goes over it. */
export const sharesFor = (amountUsd: number, priceUsd: number) => Math.floor((amountUsd / priceUsd) * 10_000 + 1e-6) / 10_000;

export interface BuyOrder {
  orderType: "MARKET";
  session: "NORMAL";
  duration: "DAY";
  orderStrategyType: "SINGLE";
  orderLegCollection: [{
    instruction: "BUY";
    quantity: number;
    quantityType?: "DOLLARS";
    instrument: { symbol: string; assetType: "EQUITY" };
  }];
}

export function marketBuy(symbol: string, quantity: number, quantityType?: "DOLLARS"): BuyOrder {
  return {
    orderType: "MARKET",
    session: "NORMAL",
    duration: "DAY",
    orderStrategyType: "SINGLE",
    orderLegCollection: [{
      instruction: "BUY",
      quantity,
      ...(quantityType ? { quantityType } : {}),
      instrument: { symbol: symbol.replace(".", "/"), assetType: "EQUITY" },
    }],
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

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
  /** Schwab's full reply, account details removed. */
  raw: string;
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
    raw: (JSON.stringify(clean, null, 2) ?? "").slice(0, 6000),
  };
}
