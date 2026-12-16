import { RANGE_DAYS, type Portfolio, type SeriesPoint } from "@/lib/portfolio/types";
import type { Snapshot } from "@/lib/portfolio/snapshot-shared";
import { cryptoTotals } from "@/lib/portfolio/totals";

/**
 * What all crypto was worth: wallets, DeFi and the trading bot, less loans.
 * It comes from our own records, because the wallet source's own history
 * leaves DeFi out, so taking money out of DeFi looked like a gain.
 * The last point is now, so the line ends at the total on the page.
 */
export function cryptoHistory(p: Portfolio, snapshots: Snapshot[], currency: string, perUsd: number): SeriesPoint[] {
  if (p.demo) return p.history.map((h) => ({ t: h.t, v: h.v * perUsd }));
  const first = p.updatedAt - RANGE_DAYS[p.range] * 864e5;
  return [
    // Records with a missing source would look like a crash, so they're left out.
    ...snapshots.filter((s) => !s.partial && s.t >= first && s.t < p.updatedAt).map((s) => {
      const usdPer = s.rates[currency]; // the rate at the time
      return { t: s.t, v: s.crypto * (usdPer ? 1 / usdPer : perUsd) };
    }),
    { t: p.updatedAt, v: cryptoTotals(p.holdings).net * perUsd },
  ];
}
