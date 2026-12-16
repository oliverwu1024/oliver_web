// Client-safe snapshot types.

export interface Snapshot {
  /** Local date in Melbourne, YYYY-MM-DD. A day has up to four, or one once it is old. */
  date: string;
  t: number; // unix ms when taken
  crypto: number; // USD, net of debt
  cash: number; // USD
  stocks: number | null; // USD, whole brokerage account incl. its cash; null while not connected
  total: number; // USD
  /** True if any source failed, so the totals are incomplete. */
  partial: boolean;
  /** USD per 1 unit of each currency at that time, for historical conversion. */
  rates: Record<string, number>;
}

/** One is kept for each of these: the worker saves every 6 hours, which is how often DeFi is read. */
const SLOT_MS = 6 * 3_600_000;
/** After this, one a day is enough. It covers the Quarter view. */
const DETAIL_MS = 92 * 24 * 3_600_000;
const MOST = 5000; // ~12 years
const slot = (s: Snapshot) => Math.floor(s.t / SLOT_MS);

/**
 * The list with this one added, or put in place of the one from the same 6 hours.
 * Null if it's incomplete and that one isn't. Days that are old keep only their
 * last complete record. server/src/records.rs does the same.
 */
export function addSnapshot(list: Snapshot[], snap: Snapshot): Snapshot[] | null {
  const same = list.find((s) => slot(s) === slot(snap));
  if (same && snap.partial && !same.partial) return null;
  const all = [...list.filter((s) => s !== same), snap].sort((a, b) => a.t - b.t);
  const recent = (s: Snapshot) => snap.t - s.t <= DETAIL_MS;
  const daily = new Map<string, Snapshot>();
  for (const s of all) if (!recent(s) && (!s.partial || daily.get(s.date)?.partial !== false)) daily.set(s.date, s);
  return all.filter((s) => recent(s) || daily.get(s.date) === s).slice(-MOST);
}
