import "server-only";
import type { PositionRow } from "@/app/portfolio/stocks/PositionsTable";
import { isEtf } from "@/lib/news/weights";
import { schwabGet } from "./oauth";
import type { Brokerage } from "./parse";
import { parseQuotes, type PriceInfo } from "./quotes";

/** Times are a nicety: if Schwab can't provide them the table still shows. */
export async function priceTimes(symbols: string[]): Promise<Record<string, PriceInfo>> {
  if (!symbols.length) return {};
  const q = new URLSearchParams({ symbols: symbols.map((s) => s.replace(".", "/")).join(","), fields: "quote,extended,regular" });
  return schwabGet(`/marketdata/v1/quotes?${q}`).then(parseQuotes).catch(() => ({}));
}

/** Each position with its price, change, cost and gain, all in USD. */
export function positionRows(d: Brokerage | null, quotes: Record<string, PriceInfo>): PositionRow[] {
  return (d?.positions ?? []).map((p) => {
    const quote = quotes[p.symbol];
    // What Schwab valued each share at, which is what the totals use.
    const price = p.chartable && p.qty > 0 ? p.valueUsd / p.qty : null;
    const prevClose = quote?.prevCloseUsd ?? null;
    const before = p.dayChangeUsd == null ? null : p.valueUsd - p.dayChangeUsd;
    const cost = p.avgUsd == null ? null : p.avgUsd * p.qty;
    return {
      symbol: p.symbol,
      name: p.name,
      chartable: p.chartable,
      etf: isEtf(p),
      qty: p.qty,
      price,
      lastUsd: quote?.lastUsd ?? null,
      lastAt: quote?.lastAt ?? null,
      regularUsd: quote?.regularUsd ?? null,
      priceChange: price != null && prevClose ? price - prevClose : null,
      priceChangePct: price != null && prevClose ? (price / prevClose - 1) * 100 : null,
      value: p.valueUsd,
      dayChange: p.dayChangeUsd,
      dayChangePct: before && before > 0 ? (p.dayChangeUsd! / before) * 100 : null,
      cost,
      gain: cost == null ? null : p.valueUsd - cost,
      gainPct: cost && cost > 0 ? (p.valueUsd / cost - 1) * 100 : null,
    };
  });
}
