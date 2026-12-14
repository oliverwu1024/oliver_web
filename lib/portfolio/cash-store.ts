import "server-only";
import type { CashAccount } from "./cash-shared";
import { readEncrypted, writeEncrypted } from "./secure-store";

export { storageEnvNames } from "./redis";
export { storageBackend } from "./secure-store";

/** Manually entered cash accounts — stored encrypted (see secure-store.ts). */

export async function loadAccounts(): Promise<CashAccount[]> {
  const parsed = await readEncrypted<CashAccount[]>("cash");
  return Array.isArray(parsed) ? parsed : [];
}

export async function saveAccounts(accounts: CashAccount[]): Promise<void> {
  await writeEncrypted("cash", accounts);
}
