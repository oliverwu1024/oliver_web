import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";

/** Ties a Schwab login to the browser that started it, so nobody can slip their own login in. */
export const STATE_COOKIE = "pf_schwab_state";
/** Which of the two sites the owner started signing in from. */
export const FROM_COOKIE = "pf_schwab_from";
export const newState = () => randomBytes(32).toString("base64url");

export function stateMatches(cookie: string | undefined, returned: string | null): boolean {
  if (!cookie || !returned) return false;
  const a = Buffer.from(cookie);
  const b = Buffer.from(returned);
  return a.length === b.length && timingSafeEqual(a, b);
}
