import "server-only";
import { getPortfolio } from "./index";
import { readEncrypted, writeEncrypted } from "./secure-store";
import type { Portfolio } from "./types";

/**
 * Holdings for background jobs and the bot. Zerion's free plan is
 * limited across all wallets, so hourly jobs reuse a stored copy
 * (encrypted, like everything else) instead of asking again.
 */
const DOC = "holdings-cache";

export async function getCachedPortfolio(maxAgeMs: number, now = Date.now()): Promise<Portfolio> {
  const saved = await readEncrypted<Portfolio>(DOC).catch(() => null);
  if (saved && now - saved.updatedAt < maxAgeMs) return saved;
  const fresh = await getPortfolio("1d", { history: false });
  // Never store placeholders or an incomplete set of wallets.
  if (!fresh.demo && fresh.sources.every((s) => s.ok && (!s.from || s.part === "defi"))) {
    await writeEncrypted(DOC, fresh).catch((e) => console.warn("[holdings-cache]", e));
  }
  return fresh;
}
