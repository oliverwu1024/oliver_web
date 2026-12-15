import "server-only";
import { cachedFor } from "@/lib/market/cache";
import { REVALIDATE_SECONDS } from "./config";
import type { Range, SeriesPoint } from "./types";

const DAYS: Record<Range, number> = { "1d": 1, "1w": 7, "1m": 30, "3m": 90, "1y": 365 };

function cgHeaders(key?: string): Record<string, string> {
  return key
    ? { accept: "application/json", "x-cg-demo-api-key": key }
    : { accept: "application/json" };
}

export async function getBtcPrice(key?: string) {
  const res = await fetch(
    "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true",
    cachedFor(REVALIDATE_SECONDS, cgHeaders(key)),
  );
  if (!res.ok) throw new Error(`CoinGecko responded ${res.status}`);
  const body = (await res.json()) as {
    bitcoin?: { usd?: number; usd_24h_change?: number };
  };
  const usd = body.bitcoin?.usd;
  if (usd == null) throw new Error("CoinGecko returned no BTC price");
  return { usd, change24hPct: body.bitcoin?.usd_24h_change ?? null };
}

export async function getBtcPriceHistory(
  range: Range,
  key?: string,
): Promise<SeriesPoint[]> {
  const res = await fetch(
    `https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=${DAYS[range]}`,
    cachedFor(REVALIDATE_SECONDS, cgHeaders(key)),
  );
  if (!res.ok) throw new Error(`CoinGecko responded ${res.status}`);
  const body = (await res.json()) as { prices?: [number, number][] };
  return (body.prices ?? []).map(([t, v]) => ({ t, v }));
}
