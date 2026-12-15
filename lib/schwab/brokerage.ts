import "server-only";
import { cache } from "react";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { schwabConfigured, schwabGet, SchwabSignInNeeded, signInExpiry } from "./oauth";
import { parseAccounts, type Brokerage } from "./parse";

export interface BrokerageState {
  /** null until the account has loaded at least once. */
  data: Brokerage | null;
  /** off: no app key. disconnected: never signed in. expired: needs a new login. error: Schwab failed. */
  status: "off" | "disconnected" | "expired" | "error" | "ok";
  /** When `data` was loaded, ms. Older than now unless status is "ok". */
  updatedAt: number | null;
  signInExpires: number | null;
}

const DOC = "schwab-positions";

/**
 * Schwab positions, loaded once per request. If Schwab can't be read, the last
 * known positions are returned with a non-"ok" status, so net worth doesn't
 * appear to collapse every time the weekly login runs out.
 */
export const getBrokerage = cache(async (): Promise<BrokerageState> => {
  if (!schwabConfigured()) return { data: null, status: "off", updatedAt: null, signInExpires: null };
  const signInExpires = await signInExpiry().catch(() => null);
  if (signInExpires == null) return { data: null, status: "disconnected", updatedAt: null, signInExpires };
  try {
    const data = parseAccounts(await schwabGet("/trader/v1/accounts?fields=positions"));
    const updatedAt = Date.now();
    await writeEncrypted(DOC, { data, updatedAt }).catch((e) => console.warn("[schwab]", e));
    return { data, status: "ok", updatedAt, signInExpires };
  } catch (e) {
    const expired = e instanceof SchwabSignInNeeded;
    if (!expired) console.warn("[schwab]", e instanceof Error ? e.message : e);
    const last = await readEncrypted<{ data: Brokerage; updatedAt: number }>(DOC).catch(() => null);
    return { data: last?.data ?? null, updatedAt: last?.updatedAt ?? null, status: expired ? "expired" : "error", signInExpires };
  }
});

export const brokerageStale = (b: BrokerageState) => b.status === "expired" || b.status === "error";

export const forgetPositions = () => writeEncrypted(DOC, null);
