import "server-only";
import { loadAccounts, storageBackend } from "./cash-store";
import { MARKET_DATA_TAG } from "./redis";
import type { CashAccount, CashRow } from "./cash-shared";

export interface CashSummary {
  accounts: CashRow[];
  totalUsd: number;
  storage: "redis" | "file" | null;
  error?: string;
}

/**
 * USD per 1 unit of each currency.
 * Primary: ECB reference rates via frankfurter.dev (no key).
 * Fallback for currencies the ECB doesn't publish (e.g. TWD):
 * ExchangeRate-API's open endpoint (no key, daily; attribution required).
 */
async function usdRates(currencies: string[]): Promise<Record<string, number>> {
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

export async function getCash(): Promise<CashSummary> {
  const storage = storageBackend();
  let accounts: CashAccount[];
  try {
    accounts = await loadAccounts();
  } catch (e) {
    return { accounts: [], totalUsd: 0, storage, error: e instanceof Error ? e.message : "Could not load cash" };
  }
  if (accounts.length === 0) return { accounts: [], totalUsd: 0, storage };

  let rates: Record<string, number> = { USD: 1 };
  let error: string | undefined;
  try {
    rates = await usdRates([...new Set(accounts.map((a) => a.currency))]);
  } catch (e) {
    error = e instanceof Error ? e.message : "FX rates unavailable";
  }

  const rows = accounts.map((a) => {
    const rate = rates[a.currency];
    return { ...a, valueUsd: rate != null ? a.amount * rate : null };
  });
  const missing = [...new Set(rows.filter((r) => r.valueUsd == null).map((r) => r.currency))];
  if (!error && missing.length > 0) error = `No FX rate for ${missing.join(", ")}`;

  return {
    accounts: rows,
    totalUsd: rows.reduce((a, r) => a + (r.valueUsd ?? 0), 0),
    storage,
    error,
  };
}
