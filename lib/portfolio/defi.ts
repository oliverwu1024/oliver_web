import "server-only";
import type { LabeledWallet } from "./config";
import { lastGood } from "./last-good";
import { readEncrypted, writeEncrypted } from "./secure-store";
import type { Holding } from "./types";
import { getZerionHoldings } from "./zerion";

/**
 * Zerion counts DeFi positions (deposits, loans, staking) against a much
 * smaller monthly allowance than the coins sitting in a wallet. So coins are
 * read as usual, and DeFi only a few times a day, kept here in between.
 */
interface Entry {
  at: number; // ms, when Zerion last told us
  tried: number; // ms, when we last asked
  holdings: Holding[];
}
type Doc = Record<string, Entry>;

const DOC = "wallets-defi";
const HOUR = 3_600_000;
export const DEFI_EVERY_MS = 6 * HOUR;
/** After a refusal, how soon it may ask again. */
const AGAIN_MS = HOUR;
/** A monthly allowance can stay used up for weeks. The page says how old these are. */
const DEFI_GOOD_FOR_MS = 35 * 24 * HOUR;

const read = async (): Promise<Doc> => (await readEncrypted<Doc>(DOC).catch(() => null)) ?? {};

async function save(label: string, entry: Entry) {
  try {
    await writeEncrypted(DOC, { ...(await read()), [label]: entry });
  } catch (e) {
    console.warn("[wallets-defi]", e instanceof Error ? e.message : e);
  }
}

/** `from` is set when Zerion refused and these are from earlier. Throws if there is nothing to show. */
export async function getDefi(w: LabeledWallet, key: string, now = Date.now()): Promise<{ holdings: Holding[]; from?: number }> {
  let mine: Entry | undefined = (await read())[w.label];
  if (!mine) {
    // From before DeFi was kept apart.
    const id = `evm:${w.label}`;
    const copy = (await lastGood([id], now)).get(id);
    if (copy) mine = { at: copy.at, tried: 0, holdings: copy.holdings.filter((h) => h.kind !== "wallet") };
  }
  const known = mine && now - mine.at < DEFI_GOOD_FOR_MS ? mine : undefined;
  if (known && now - known.at < DEFI_EVERY_MS && known.tried > 0) return { holdings: known.holdings };
  if (known && now - known.tried < AGAIN_MS) return { holdings: known.holdings, from: known.at };
  try {
    const holdings = await getZerionHoldings(w, key, "only_complex");
    await save(w.label, { at: now, tried: now, holdings });
    return { holdings };
  } catch (e) {
    if (!known) throw e;
    console.warn(`[wallets-defi] ${w.label}: ${e instanceof Error ? e.message : e}`);
    await save(w.label, { ...known, tried: now });
    return { holdings: known.holdings, from: known.at };
  }
}
