import "server-only";
import { readEncrypted, writeEncrypted } from "./secure-store";
import { BOT_SYMBOL, type Holding, type Portfolio } from "./types";

/**
 * The last good copy of each wallet. Free data sources refuse requests now and
 * then, and one of them shouldn't make part of net worth disappear. The Rust
 * server reads these copies too, so the two don't both use up the same limits.
 */
export interface Copy {
  at: number; // ms
  holdings: Holding[];
}

const DOC = "wallets-last";
/** Older than this, a wallet counts as missing again. The page says how old a copy is. */
export const GOOD_FOR_MS = 7 * 24 * 3_600_000;
const SAVE_EVERY_MS = 10 * 60_000;
let savedAt = 0; // this process only: saves are cheap, just not needed on every page view

const read = async () => readEncrypted<Record<string, Copy>>(DOC).catch(() => null);

/** Copies by wallet id, like "evm:Main". Before any were saved, the last complete portfolio stands in. */
export async function lastGood(ids: string[], now = Date.now()): Promise<Map<string, Copy>> {
  const [copies, whole] = await Promise.all([read(), readEncrypted<Portfolio>("holdings-cache").catch(() => null)]);
  const out = new Map<string, Copy>();
  for (const id of ids) {
    const [kind, label] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    const mine = (h: Holding) => h.symbol !== BOT_SYMBOL && label.split(", ").includes(h.walletLabel) && kind === (h.chain === "solana" || h.chain === "bitcoin" ? h.chain : "evm");
    const from = whole && !whole.demo && !whole.sources?.some((s) => s.from) ? { at: whole.updatedAt, holdings: whole.holdings.filter(mine) } : null;
    const best = [copies?.[id], from?.holdings.length ? from : null].filter((c) => !!c).sort((a, b) => b.at - a.at)[0];
    if (best && now - best.at < GOOD_FOR_MS) out.set(id, best);
  }
  return out;
}

export async function keepGood(fresh: Map<string, Holding[]>, now = Date.now()): Promise<void> {
  if (!fresh.size || now - savedAt < SAVE_EVERY_MS) return;
  savedAt = now;
  // Only a convenience: whatever goes wrong here, the page still has its numbers.
  try {
    const copies = { ...(await read()), ...Object.fromEntries([...fresh].map(([id, holdings]) => [id, { at: now, holdings }])) };
    await writeEncrypted(DOC, copies);
  } catch (e) {
    console.warn("[wallets-last]", e instanceof Error ? e.message : e);
  }
}
