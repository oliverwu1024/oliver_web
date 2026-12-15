import "server-only";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { getCandles, type CandleResult } from "./candles";
import type { Market } from "./types";

/**
 * Daily candles for the radar, journal and alerts. Crypto is fetched live.
 * Stocks are kept in storage: Twelve Data's free plan allows 8 requests a
 * minute and 800 a day, so a full watchlist can't be fetched on every view.
 */

const HOUR = 3_600_000;
const STALE_LIMIT = 5 * 24 * HOUR; // long weekend

/** Roughly US trading hours, with time for the closing bar to settle. */
export function usMarketActive(now: Date): boolean {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  return !["Sat", "Sun"].includes(p.weekday) && minutes >= 9 * 60 + 30 && minutes < 17 * 60 + 30;
}

type Saved = CandleResult & { savedAt: number };

export async function getDailyCandles(market: Market, symbol: string, now = Date.now()): Promise<CandleResult> {
  if (market === "crypto") return getCandles("crypto", symbol, "1d");
  const doc = `stock-1d-${symbol}`;
  const saved = await readEncrypted<Saved>(doc).catch(() => null);
  const age = saved ? now - saved.savedAt : Infinity;
  if (saved && age < (usMarketActive(new Date(now)) ? 0.9 * HOUR : 3 * HOUR)) return saved;
  try {
    const fresh = await getCandles("stock", symbol, "1d");
    await writeEncrypted(doc, { ...fresh, savedAt: now } satisfies Saved).catch((e) => console.warn("[daily]", e));
    return fresh;
  } catch (e) {
    if (saved && age < STALE_LIMIT) return saved; // e.g. over the per-minute limit: slightly old beats missing
    throw e;
  }
}
