import "server-only";
import { schwabConfigured, schwabGet, signInExpiry } from "@/lib/schwab/oauth";
import { parseHistory } from "@/lib/schwab/parse";
import { aggregate, WEEK_OFFSET } from "./aggregate";
import type { Candle, Interval } from "./types";

/** Daily and weekly stock bars from Schwab, or null when it isn't connected (then Twelve Data is used). */
export async function schwabCandles(symbol: string, interval: Interval): Promise<Candle[] | null> {
  if ((interval !== "1d" && interval !== "1w") || !schwabConfigured()) return null;
  try {
    const expires = await signInExpiry();
    if (!expires || Date.now() >= expires) return null;
    const q = new URLSearchParams({
      symbol: symbol.replace(".", "/"),
      periodType: "year",
      period: interval === "1d" ? "5" : "20",
      frequencyType: "daily",
      frequency: "1",
      needExtendedHoursData: "false",
      endDate: String(Date.now()), // without it, Schwab stops at the business day before
    });
    const daily = parseHistory(await schwabGet(`/marketdata/v1/pricehistory?${q}`));
    return interval === "1d" ? daily : aggregate(daily, 7 * 86400, WEEK_OFFSET);
  } catch (e) {
    console.warn(`[candles] Schwab ${symbol} ${interval}: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
