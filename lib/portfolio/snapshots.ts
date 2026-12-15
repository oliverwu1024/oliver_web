import "server-only";
import { brokerageStale, getBrokerage } from "@/lib/schwab/brokerage";
import { getPortfolio } from ".";
import { getCash } from "./cash";
import { getUsdRates } from "./fx";
import { readEncrypted, writeEncrypted } from "./secure-store";
import type { Snapshot } from "./snapshot-shared";
import { cryptoTotals } from "./totals";

/** Daily net-worth snapshots, stored encrypted like cash (secure-store.ts). */

/** A wallet copied from longer ago than this makes the day incomplete. */
const OLD_COPY_MS = 6 * 3_600_000;
const MAX_SNAPSHOTS = 5000; // ~13 years of dailies

export function melbourneDate(d = new Date()) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne" }).format(d);
}

export async function loadSnapshots(): Promise<Snapshot[]> {
  const list = await readEncrypted<Snapshot[]>("snapshots");
  return Array.isArray(list) ? list.sort((a, b) => a.date.localeCompare(b.date)) : [];
}

export type SnapshotResult =
  | { status: "saved"; date: string; partial: boolean }
  | { status: "skipped"; reason: string };

export async function takeSnapshot(): Promise<SnapshotResult> {
  const [crypto, cash, brokerage] = await Promise.all([
    getPortfolio("1d", { history: false }),
    getCash(),
    getBrokerage(),
  ]);
  if (crypto.demo) {
    return { status: "skipped", reason: "No real crypto data configured (demo mode)" };
  }
  const rates = await getUsdRates().catch(() => ({ USD: 1 }) as Record<string, number>);

  const c = cryptoTotals(crypto.holdings);
  const now = new Date();
  const snap: Snapshot = {
    date: melbourneDate(now),
    t: now.getTime(),
    crypto: c.net,
    cash: cash.totalUsd,
    stocks: brokerage.data?.totalUsd ?? null,
    total: c.net + cash.totalUsd + (brokerage.data?.totalUsd ?? 0),
    partial: crypto.sources.some((s) => !s.ok || (s.from != null && now.getTime() - s.from > OLD_COPY_MS)) || Boolean(cash.error) || brokerageStale(brokerage),
    rates,
  };

  const list = await loadSnapshots();
  const i = list.findIndex((s) => s.date === snap.date);
  if (i >= 0) {
    // Never replace a complete snapshot with an incomplete one for the same day.
    if (snap.partial && !list[i].partial) {
      return { status: "skipped", reason: "Today's complete snapshot kept (sources failing now)" };
    }
    list[i] = snap;
  } else {
    list.push(snap);
  }
  await writeEncrypted("snapshots", list.slice(-MAX_SNAPSHOTS));
  return { status: "saved", date: snap.date, partial: snap.partial };
}
