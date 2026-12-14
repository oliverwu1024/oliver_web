import "server-only";
import { loadAccounts, storageBackend } from "./cash-store";
import { getUsdRates } from "./fx";
import type { CashAccount, CashRow } from "./cash-shared";

export interface CashSummary {
  accounts: CashRow[];
  totalUsd: number;
  storage: "redis" | "file" | null;
  error?: string;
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
    rates = await getUsdRates([...new Set(accounts.map((a) => a.currency))]);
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
