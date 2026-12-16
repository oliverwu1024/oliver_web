import "server-only";
import { brokerageStale, getBrokerage } from "@/lib/schwab/brokerage";
import { getPortfolio } from ".";
import { getCash } from "./cash";
import { getUsdRates } from "./fx";
import { readEncrypted, writeEncrypted } from "./secure-store";
import { addSnapshot, type Snapshot } from "./snapshot-shared";
import { cryptoTotals } from "./totals";

/** Net-worth snapshots, one every 6 hours, stored encrypted like cash (secure-store.ts). */

/** A wallet copied from longer ago than this makes the record incomplete. */
const OLD_COPY_MS = 6 * 3_600_000;

export function melbourneDate(d = new Date()) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne" }).format(d);
}

export async function loadSnapshots(): Promise<Snapshot[]> {
  const list = await readEncrypted<Snapshot[]>("snapshots");
  return Array.isArray(list) ? list.sort((a, b) => a.t - b.t) : [];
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

  const list = addSnapshot(await loadSnapshots(), snap);
  if (!list) return { status: "skipped", reason: "The complete record from a moment ago was kept (sources failing now)" };
  await writeEncrypted("snapshots", list);
  return { status: "saved", date: snap.date, partial: snap.partial };
}
