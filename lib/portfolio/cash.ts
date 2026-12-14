import "server-only";
import { loadAccounts, storageBackend } from "./cash-store";
import type { CashAccount, CashRow } from "./cash-shared";

export interface CashSummary {
  accounts: CashRow[];
  totalUsd: number;
  storage: "redis" | "file" | null;
  error?: string;
}

/** USD per 1 unit of each currency, from the ECB via frankfurter (no key). */
async function usdRates(currencies: string[]): Promise<Record<string, number>> {
  const need = currencies.filter((c) => c !== "USD");
  if (need.length === 0) return { USD: 1 };
  const res = await fetch(
    `https://api.frankfurter.dev/v1/latest?base=USD&symbols=${need.join(",")}`,
    { next: { revalidate: 3600 } },
  );
  if (!res.ok) throw new Error(`FX rates unavailable (${res.status})`);
  const body = (await res.json()) as { rates?: Record<string, number> };
  const out: Record<string, number> = { USD: 1 };
  for (const [cur, perUsd] of Object.entries(body.rates ?? {})) {
    if (perUsd > 0) out[cur] = 1 / perUsd;
  }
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
