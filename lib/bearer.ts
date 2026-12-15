import "server-only";
import { timingSafeEqual } from "node:crypto";

/** Constant-time check of `Authorization: Bearer <secret>`. False for everyone if the secret is unset. */
export function bearerMatches(header: string | null, secret: string | undefined): boolean {
  if (!secret?.trim() || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
