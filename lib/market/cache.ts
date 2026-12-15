import "server-only";
import { MARKET_DATA_TAG } from "@/lib/portfolio/redis";

/**
 * Fetch options that cache a reply for at most `seconds`.
 *
 * Next.js alone doesn't promise that: once an entry expires it still returns
 * the old reply and refreshes it in the background, so a page or alert that
 * runs once an hour would always see data from an hour ago. Headers are part
 * of the cache key, so a header that changes every window makes the first
 * request of each window wait for fresh data. It costs no extra requests.
 */
export function cachedFor(seconds: number, headers: Record<string, string> = {}, now = Date.now()) {
  return {
    headers: { ...headers, "x-cache-window": String(Math.floor(now / 1000 / seconds)) } as Record<string, string>,
    next: { revalidate: seconds, tags: [MARKET_DATA_TAG] },
  };
}
