import { POPULAR } from "@/lib/market/popular-names";

const KNOWN = new Set([...POPULAR.stock.find((g) => g.group === "Index ETFs")!.items.map((s) => s.symbol), "IBIT", "ETHA"]);

/** Schwab usually says what is a fund. Watched stocks only have a ticker and a name. */
export const isEtf = (s: { symbol: string; name: string; assetType?: string }) =>
  s.assetType === "ETF" || s.assetType === "COLLECTIVE_INVESTMENT" || KNOWN.has(s.symbol) || /\bETFs?\b/i.test(s.name);

/**
 * How much of the stock news each name should get. An ETF gets its percentage
 * of everything held in stocks; companies share what is left equally, however
 * much of each is held. Empty when nothing is held, which means equal turns.
 */
export function stockWeights(held: { symbol: string; valueUsd: number; etf: boolean }[], followed: { symbol: string; name: string }[]): Map<string, number> {
  const own = held.filter((h) => h.valueUsd > 0);
  const total = own.reduce((a, h) => a + h.valueUsd, 0);
  if (total <= 0) return new Map();
  const weights = new Map(own.filter((h) => h.etf).map((h) => [h.symbol, h.valueUsd / total]));
  const left = 1 - [...weights.values()].reduce((a, w) => a + w, 0);
  const heldEtf = new Map(held.map((h) => [h.symbol, h.etf]));
  const companies = followed.filter((f) => !(heldEtf.get(f.symbol) ?? isEtf(f)));
  for (const c of companies) weights.set(c.symbol, Math.max(left, 0) / companies.length);
  return weights;
}
