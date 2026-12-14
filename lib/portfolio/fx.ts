import "server-only";
import { cookies } from "next/headers";
import { CURRENCIES } from "./cash-shared";
import { MARKET_DATA_TAG } from "./redis";
import type { Holding, SeriesPoint } from "./types";

export const DISPLAY_COOKIE = "pf_ccy";

/**
 * USD per 1 unit of each currency.
 * Primary: ECB reference rates via frankfurter.dev (no key).
 * Fallback for currencies the ECB doesn't publish (e.g. TWD):
 * ExchangeRate-API's open endpoint (no key, daily; attribution required).
 */
export async function getUsdRates(
  currencies: readonly string[] = CURRENCIES,
): Promise<Record<string, number>> {
  const out: Record<string, number> = { USD: 1 };
  const need = currencies.filter((c) => c !== "USD");
  if (need.length === 0) return out;

  const ecbRes = await fetch("https://api.frankfurter.dev/v1/latest?base=USD", {
    next: { revalidate: 3600, tags: [MARKET_DATA_TAG] },
  }).catch(() => null);
  if (ecbRes?.ok) {
    const body = (await ecbRes.json()) as { rates?: Record<string, number> };
    for (const [cur, perUsd] of Object.entries(body.rates ?? {})) {
      if (perUsd > 0) out[cur] = 1 / perUsd;
    }
  }

  if (need.some((c) => out[c] == null)) {
    const res = await fetch("https://open.er-api.com/v6/latest/USD", {
      next: { revalidate: 3600, tags: [MARKET_DATA_TAG] },
    }).catch(() => null);
    if (res?.ok) {
      const body = (await res.json()) as { result?: string; rates?: Record<string, number> };
      if (body.result === "success") {
        for (const c of need) {
          const perUsd = body.rates?.[c];
          if (out[c] == null && perUsd && perUsd > 0) out[c] = 1 / perUsd;
        }
      }
    }
  }

  if (need.every((c) => out[c] == null)) throw new Error("FX rates unavailable");
  return out;
}

export interface DisplayFx {
  currency: string;
  /** Multiply a USD amount by this to get the display currency. */
  perUsd: number;
  /** True if the chosen currency had no rate and we fell back to USD. */
  fellBack: boolean;
}

/** The display currency chosen in the header switcher (cookie), default USD. */
export async function readDisplayCurrency(): Promise<string> {
  const chosen = (await cookies()).get(DISPLAY_COOKIE)?.value?.toUpperCase();
  return chosen && (CURRENCIES as readonly string[]).includes(chosen) ? chosen : "USD";
}

export async function getDisplayFx(): Promise<DisplayFx> {
  const currency = await readDisplayCurrency();
  if (currency === "USD") return { currency, perUsd: 1, fellBack: false };
  try {
    const usdPer = (await getUsdRates([currency]))[currency];
    if (usdPer) return { currency, perUsd: 1 / usdPer, fellBack: false };
  } catch {
    /* fall through */
  }
  return { currency: "USD", perUsd: 1, fellBack: true };
}

export function convertHoldings(holdings: Holding[], k: number): Holding[] {
  if (k === 1) return holdings;
  return holdings.map((h) => ({
    ...h,
    price: h.price == null ? null : h.price * k,
    value: h.value * k,
    change24hAbs: h.change24hAbs == null ? null : h.change24hAbs * k,
  }));
}

export function convertSeries(series: SeriesPoint[], k: number): SeriesPoint[] {
  return k === 1 ? series : series.map((p) => ({ t: p.t, v: p.v * k }));
}
