import { POPULAR } from "@/lib/market/popular-names";

const KNOWN = new Set([...POPULAR.stock.find((g) => g.group === "Index ETFs")!.items.map((s) => s.symbol), "IBIT", "ETHA"]);

/** Schwab usually says what is a fund. Watched stocks only have a ticker and a name. */
export const isEtf = (s: { symbol: string; name: string; assetType?: string }) =>
  s.assetType === "ETF" || s.assetType === "COLLECTIVE_INVESTMENT" || KNOWN.has(s.symbol) || /\bETFs?\b/i.test(s.name);

export interface StockSplit {
  companies: Set<string>;
  etfs: Map<string, number>;
}

/**
 * The stocks followed, as companies and ETFs. Each ETF has its percentage of the money held in ETFs (0–1).
 * One that is only watched has 0. With none held, they all count the same.
 */
export function splitStocks(held: { symbol: string; valueUsd: number; etf: boolean }[], followed: { symbol: string; name: string }[]): StockSplit {
  const known = new Map(held.map((h) => [h.symbol, h]));
  const etfs = followed.filter((f) => known.get(f.symbol)?.etf ?? isEtf(f)).map((f) => f.symbol);
  const value = (s: string) => Math.max(known.get(s)?.valueUsd ?? 0, 0);
  const total = etfs.reduce((a, s) => a + value(s), 0);
  return {
    companies: new Set(followed.map((f) => f.symbol).filter((s) => !etfs.includes(s))),
    etfs: new Map(etfs.map((s) => [s, total > 0 ? value(s) / total : 1])),
  };
}
