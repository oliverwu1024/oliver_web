/** When and at what price each stock last traded, from Schwab's quotes. Pure. */

export interface PriceInfo {
  /** Last trade in any session, including extended and overnight hours. */
  lastUsd: number;
  lastAt: number; // ms
  /** Last price of the regular session (the 4pm close when the market is shut). */
  regularUsd: number | null;
  /** Previous close, worked out from Schwab's own dollar change. */
  prevCloseUsd: number | null;
  /** Change since the previous close, %. */
  changePct: number | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const pos = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** netChange is measured from the previous close, so price − netChange gives that close. */
function prevClose(quote: Obj): number | null {
  const price = pos(quote.lastPrice);
  const net = typeof quote.netChange === "number" && Number.isFinite(quote.netChange) ? quote.netChange : null;
  return price != null && net != null ? pos(price - net) : null;
}

/** Symbols Schwab doesn't answer for, or answers without a time, are left out. */
export function parseQuotes(body: unknown): Record<string, PriceInfo> {
  const out: Record<string, PriceInfo> = {};
  for (const [symbol, raw] of Object.entries(obj(body))) {
    const q = obj(raw);
    const regular = obj(q.regular);
    const trades = [
      [obj(q.quote).lastPrice, obj(q.quote).tradeTime],
      [obj(q.extended).lastPrice, obj(q.extended).tradeTime],
      [regular.regularMarketLastPrice, regular.regularMarketTradeTime],
    ].flatMap(([p, t]) => (pos(p) && pos(t) ? [{ p: pos(p)!, t: pos(t)! }] : []));
    if (!trades.length) continue;
    const last = trades.reduce((a, b) => (b.t > a.t ? b : a));
    const prevCloseUsd = prevClose(obj(q.quote));
    out[symbol.replace("/", ".")] = {
      lastUsd: last.p, lastAt: last.t, regularUsd: pos(regular.regularMarketLastPrice), prevCloseUsd,
      changePct: prevCloseUsd ? (last.p / prevCloseUsd - 1) * 100 : null,
    };
  }
  return out;
}
