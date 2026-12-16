import "server-only";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { withLock } from "@/lib/portfolio/once";
import type { BuyOrder } from "./order";
import { SITE_URL } from "@/lib/telegram/api";

/**
 * Schwab sign-in. The owner logs in on Schwab's own site; we only ever see the
 * one-time code it returns. Tokens are stored encrypted. An access token lasts
 * 30 minutes and is renewed on its own; after 7 days Schwab requires a new login.
 */

export const SCHWAB_BASE = "https://api.schwabapi.com";
const BASE = SCHWAB_BASE;
const DOC = "schwab-tokens";
export const SIGN_IN_DAYS = 7;
const DAY = 86_400_000;

interface Tokens {
  access: string;
  accessExpires: number;
  refresh: string;
  connectedAt: number;
  /** Schwab refused the refresh token; only a new login helps. */
  rejected?: boolean;
}

export class SchwabSignInNeeded extends Error {
  constructor() {
    super("Schwab sign-in has expired");
    this.name = "SchwabSignInNeeded";
  }
}

const creds = () => {
  const id = process.env.SCHWAB_CLIENT_ID?.trim();
  const secret = process.env.SCHWAB_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
};
export const schwabConfigured = () => creds() !== null;

/** Must match the callback URL registered with Schwab character for character. */
export const callbackUrl = () => process.env.SCHWAB_CALLBACK_URL?.trim() || `${SITE_URL}/api/schwab/callback`;
/** False for a 127.0.0.1 callback, where the owner pastes the final address back instead. */
export const callbackIsOurs = () => callbackUrl().endsWith("/api/schwab/callback");

export function authorizeUrl(state: string): string {
  const c = creds();
  if (!c) throw new Error("Schwab isn't configured");
  const q = new URLSearchParams({ response_type: "code", client_id: c.id, redirect_uri: callbackUrl(), state });
  return `${BASE}/v1/oauth/authorize?${q}`;
}

async function requestTokens(form: Record<string, string>): Promise<{ access: string; refresh?: string; expiresIn: number } | "rejected"> {
  const c = creds();
  if (!c) throw new Error("Schwab isn't configured");
  let res: Response;
  try {
    res = await fetch(`${BASE}/v1/oauth/token`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${c.id}:${c.secret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form),
      cache: "no-store",
      signal: AbortSignal.timeout(7_000), // well within the 10 seconds a lock lasts
    });
  } catch {
    throw new Error("Schwab sign-in service could not be reached");
  }
  if (res.status === 400 || res.status === 401) return "rejected";
  if (!res.ok) throw new Error(`Schwab sign-in responded ${res.status}`);
  const t = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!t.access_token) throw new Error("Schwab sign-in returned no token");
  return { access: t.access_token, refresh: t.refresh_token, expiresIn: t.expires_in ?? 1800 };
}

/** Swap the one-time code for tokens. False if Schwab refused it (codes expire within seconds). */
export async function exchangeCode(code: string, now = Date.now()): Promise<boolean> {
  const t = await requestTokens({ grant_type: "authorization_code", code, redirect_uri: callbackUrl() });
  if (t === "rejected" || !t.refresh) return false;
  await writeEncrypted(DOC, {
    access: t.access, accessExpires: now + t.expiresIn * 1000, refresh: t.refresh, connectedAt: now,
  } satisfies Tokens);
  return true;
}

export async function disconnect(): Promise<void> {
  await writeEncrypted(DOC, null);
}

/** When the current login runs out (ms), or null if never connected. */
export async function signInExpiry(): Promise<number | null> {
  const t = await readEncrypted<Tokens>(DOC);
  return t ? (t.rejected ? 0 : t.connectedAt + SIGN_IN_DAYS * DAY) : null;
}

async function signedIn(now: number): Promise<Tokens> {
  const t = await readEncrypted<Tokens>(DOC);
  if (!t || t.rejected || now >= t.connectedAt + SIGN_IN_DAYS * DAY) throw new SchwabSignInNeeded();
  return t;
}

/** The Rust server renews it too. They take turns, so one never renews while the other is. */
export async function accessToken(force = false, now = Date.now()): Promise<string> {
  const before = await signedIn(now);
  if (!force && now < before.accessExpires - 120_000) return before.access;
  return withLock("schwab-sign-in", async () => {
    const t = await signedIn(now);
    // Someone else may have renewed it while we waited.
    const renewed = t.access !== before.access && now < t.accessExpires - 120_000;
    return renewed ? t.access : renew(t, now);
  });
}

async function renew(t: Tokens, now: number): Promise<string> {
  const fresh = await requestTokens({ grant_type: "refresh_token", refresh_token: t.refresh });
  if (fresh === "rejected") {
    await writeEncrypted(DOC, { ...t, rejected: true } satisfies Tokens);
    throw new SchwabSignInNeeded();
  }
  // The 7 days count from the login, not from this renewal.
  await writeEncrypted(DOC, {
    ...t, access: fresh.access, accessExpires: now + fresh.expiresIn * 1000, refresh: fresh.refresh ?? t.refresh,
  } satisfies Tokens);
  return fresh.access;
}

/** GET a Schwab endpoint. Never cached: account data only lives in our encrypted store. */
export async function schwabGet(path: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken(attempt > 0);
    const res = await fetch(`${BASE}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 && attempt === 0) continue; // token cut short: renew once
    if (!res.ok) throw new Error(`Schwab responded ${res.status}`);
    return res.json();
  }
}

export function assertAccountHash(hash: string): void {
  if (!/^[A-Za-z0-9]{16,128}$/.test(hash)) throw new Error("Unexpected Schwab account id");
}

/** The opaque id Schwab uses for the account in order requests. */
export async function accountHash(): Promise<string> {
  const accounts = await schwabGet("/trader/v1/accounts/accountNumbers");
  if (!Array.isArray(accounts) || accounts.length !== 1) throw new Error("Ordering works with exactly one Schwab account for now");
  const hash = String((accounts[0] as { hashValue?: unknown }).hashValue ?? "");
  assertAccountHash(hash);
  return hash;
}

/**
 * Ask Schwab to check an order WITHOUT placing it. The path is fixed: placing
 * one is only possible through place.ts.
 */
export async function schwabPreviewOrder(hash: string, order: BuyOrder): Promise<{ status: number; body: unknown }> {
  assertAccountHash(hash);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}/trader/v1/accounts/${hash}/previewOrder`, {
      method: "POST",
      headers: { authorization: `Bearer ${await accessToken(attempt > 0)}`, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(order),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 && attempt === 0) continue;
    const text = await res.text();
    let body: unknown = text.slice(0, 500);
    try {
      body = JSON.parse(text);
    } catch {
      /* keep the text */
    }
    return { status: res.status, body };
  }
}
