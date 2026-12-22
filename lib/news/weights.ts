import { POPULAR } from "@/lib/market/popular-names";

const KNOWN = new Set([...POPULAR.stock.find((g) => g.group === "Index ETFs")!.items.map((s) => s.symbol), "IBIT", "ETHA"]);

/** Schwab usually says what is a fund. Watched stocks only have a ticker and a name. */
export const isEtf = (s: { symbol: string; name: string; assetType?: string }) =>
  s.assetType === "ETF" || s.assetType === "COLLECTIVE_INVESTMENT" || KNOWN.has(s.symbol) || /\bETFs?\b/i.test(s.name);
