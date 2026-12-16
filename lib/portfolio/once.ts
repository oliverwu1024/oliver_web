import "server-only";
import { randomUUID } from "node:crypto";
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

const LOCK_MS = 10_000;

/** Run `fn` while holding a short lock, so two requests can't overwrite each other's changes to one document. */
export async function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const redis = getRedis();
  const key = `portfolio:lock:${name}`;
  const token = randomUUID();
  const deadline = Date.now() + LOCK_MS;
  for (;;) {
    const got = redis ? (await redis.set(key, token, { nx: true, px: LOCK_MS })) === "OK" : !local.has(key) && !!local.add(key);
    if (got) break;
    if (Date.now() > deadline) throw new Error("Someone else is changing this, try again");
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    return await fn();
  } finally {
    if (!redis) local.delete(key);
    else if ((await redis.get(key).catch(() => null)) === token) await redis.del(key).catch(() => {});
  }
}
