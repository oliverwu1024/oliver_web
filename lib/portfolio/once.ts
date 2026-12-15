import "server-only";
import { getRedis } from "./redis";

const local = new Set<string>(); // dev fallback, one process

/** True for the first caller with this key, false for everyone after. Atomic in Redis. */
export async function claimOnce(key: string, ttlSeconds = 30 * 86_400): Promise<boolean> {
  const redis = getRedis();
  if (redis) return (await redis.set(`portfolio:once:${key}`, 1, { nx: true, ex: ttlSeconds })) === "OK";
  if (local.has(key)) return false;
  local.add(key);
  return true;
}
