import type { Candle } from "@/lib/market/types";

/**
 * Schwab response parsing. Pure and strict: a missing or unexpected number is
 * an error, never a silent zero, because these figures feed net worth.
 */

export interface StockPosition {
  symbol: string;
  name: string;
  assetType: string;
  qty: number;
  /** Average cost per share, USD. */
  avgUsd: number | null;
  valueUsd: number;
  dayChangeUsd: number | null;
  /** Shares and ETFs have a chart and a dip score; options, bonds etc. don't. */
  chartable: boolean;
}

export interface Brokerage {
  positions: StockPosition[];
  /** Cash in the account: total value minus positions. Negative on margin. */
  cashUsd: number;
  totalUsd: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
function need(v: unknown, what: string): number {
  const n = num(v);
  if (n == null) throw new Error(`Schwab's reply had no ${what}`);
  return n;
}

const CHARTABLE = new Set(["EQUITY", "ETF", "COLLECTIVE_INVESTMENT"]);

/** Combine every account in GET /trader/v1/accounts?fields=positions. Account numbers are dropped here. */
export function parseAccounts(body: unknown): Brokerage {
  if (!Array.isArray(body) || body.length === 0) throw new Error("Schwab returned no accounts");
  const bySymbol = new Map<string, StockPosition & { cost: number | null }>();
  let totalUsd = 0;
  for (const entry of body) {
    const acct = obj(obj(entry).securitiesAccount);
    totalUsd += need(obj(acct.currentBalances).liquidationValue, "account value");
    for (const raw of Array.isArray(acct.positions) ? acct.positions : []) {
      const p = obj(raw);
      const inst = obj(p.instrument);
      const symbol = typeof inst.symbol === "string" ? inst.symbol.trim().replace("/", ".") : "";
      if (!symbol) throw new Error("Schwab's reply had a position without a symbol");
      const qty = need(p.longQuantity, "quantity") - (num(p.shortQuantity) ?? 0);
      const valueUsd = need(p.marketValue, "position value");
      const avg = num(p.averagePrice);
      const day = num(p.currentDayProfitLoss);
      const assetType = typeof inst.assetType === "string" ? inst.assetType : "OTHER";
      const seen = bySymbol.get(symbol);
      const cost = avg == null ? null : avg * qty;
      if (seen) {
        seen.qty += qty;
        seen.valueUsd += valueUsd;
        seen.cost = seen.cost == null || cost == null ? null : seen.cost + cost;
        seen.dayChangeUsd = seen.dayChangeUsd == null || day == null ? null : seen.dayChangeUsd + day;
      } else {
        bySymbol.set(symbol, {
          symbol,
          name: typeof inst.description === "string" && inst.description ? inst.description : symbol,
          assetType,
          qty,
          avgUsd: avg,
          valueUsd,
          dayChangeUsd: day,
          chartable: CHARTABLE.has(assetType) && /^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol),
          cost,
        });
      }
    }
  }
  const positions = [...bySymbol.values()]
    .map(({ cost, ...p }) => ({ ...p, avgUsd: cost == null || p.qty === 0 ? null : cost / p.qty }))
    .sort((a, b) => b.valueUsd - a.valueUsd);
  return { positions, totalUsd, cashUsd: totalUsd - positions.reduce((a, p) => a + p.valueUsd, 0) };
}

/** GET /marketdata/v1/pricehistory → candles stamped at UTC midnight, like our other daily sources. */
export function parseHistory(body: unknown): Candle[] {
  const rows = obj(body).candles;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("Schwab has no price history for this ticker");
  const byDay = new Map<number, Candle>();
  for (const raw of rows) {
    const r = obj(raw);
    const t = Math.floor(need(r.datetime, "candle date") / 86_400_000) * 86_400;
    byDay.set(t, {
      t, o: need(r.open, "price"), h: need(r.high, "price"), l: need(r.low, "price"), c: need(r.close, "price"), v: num(r.volume) ?? 0,
    });
  }
  return [...byDay.values()].sort((a, b) => a.t - b.t);
}
