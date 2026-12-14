import "server-only";
import { Redis } from "@upstash/redis";

/**
 * Finds the Upstash REST credentials. Vercel's integration may add a custom
 * prefix (e.g. STORAGE_KV_REST_API_URL), so match on the suffix and pair each
 * URL with the token that shares its prefix.
 */
function redisCredentials(): { url: string; token: string } | null {
  const env = process.env;
  const pairs: [string, string][] = [
    ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
    ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
  ];
  for (const [urlSuffix, tokenSuffix] of pairs) {
    for (const key of Object.keys(env)) {
      if (!key.endsWith(urlSuffix)) continue;
      const prefix = key.slice(0, key.length - urlSuffix.length);
      const url = env[key];
      const token = env[prefix + tokenSuffix];
      if (url && token) return { url, token };
    }
  }
  return null;
}

export function getRedis(): Redis | null {
  const creds = redisCredentials();
  return creds ? new Redis(creds) : null;
}

/** Names (never values) of env vars that look storage-related — for diagnostics. */
export function storageEnvNames(): string[] {
  return Object.keys(process.env)
    .filter((k) => /(KV|REDIS|UPSTASH)/i.test(k))
    .sort();
}

/** Cache tag on every market-data fetch, so "Refresh now" can expire them. */
export const MARKET_DATA_TAG = "portfolio-market-data";
