import "server-only";
import { getRedis } from "./redis";

/** Zerion's free plan is limited; a full refresh costs a handful of requests. */
export const REFRESH_COOLDOWN_SECONDS = 60;
const LOCK_KEY = "portfolio:refresh-lock";
let localLockUntil = 0; // fallback when Redis isn't configured (dev)

/** Returns null if a refresh may proceed, otherwise seconds left to wait. */
export async function acquireRefreshSlot(): Promise<number | null> {
  const redis = getRedis();
  if (redis) {
    const ok = await redis.set(LOCK_KEY, Date.now(), { nx: true, ex: REFRESH_COOLDOWN_SECONDS });
    if (ok === "OK") return null;
    return Math.max(await redis.ttl(LOCK_KEY), 1);
  }
  const now = Date.now();
  if (now < localLockUntil) return Math.ceil((localLockUntil - now) / 1000);
  localLockUntil = now + REFRESH_COOLDOWN_SECONDS * 1000;
  return null;
}
