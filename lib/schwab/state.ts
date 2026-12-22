import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { SITE_URL } from "@/lib/telegram/api";

/** Ties a Schwab login to the browser that started it, so nobody can slip their own login in. */
export const STATE_COOKIE = "pf_schwab_state";
export const newState = () => randomBytes(32).toString("base64url");

export function stateMatches(cookie: string | undefined, returned: string | null): boolean {
  if (!cookie || !returned) return false;
  const a = Buffer.from(cookie);
  const b = Buffer.from(returned);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Where Schwab sends the owner back to. The Rust server gets the same address through the shared settings. */
export const callbackUrl = () => process.env.SCHWAB_CALLBACK_URL?.trim() || `${SITE_URL}/api/schwab/callback`;
