import "server-only";
import { sendFileToOwner } from "@/lib/telegram/api";
import { withLock } from "./once";
import { hasDataKey, listDocuments, readBox, relock } from "./secure-store";
import { melbourneDate } from "./snapshots";

/** Key rotation and backups. Both work on encrypted boxes and report counts only. */

export interface RotationResult {
  /** "done" means every document opens with the new key and the old key can go. */
  status: "done" | "incomplete" | "no-new-key";
  converted: number;
  already: number;
  failed: number;
}

/** Re-lock everything with DATA_ENCRYPTION_KEY. Safe to run again at any time. */
export async function rotateKeys(): Promise<RotationResult> {
  const r: RotationResult = { status: "no-new-key", converted: 0, already: 0, failed: 0 };
  if (!hasDataKey()) return r;
  return withLock("rotate-key", async () => {
    for (const name of await listDocuments()) {
      try {
        let result = await relock(name);
        if (result === "changed") result = await relock(name); // saved meanwhile, so it already uses the new key
        if (result === "converted") r.converted++;
        else if (result === "already") r.already++;
        else if (result === "changed") r.failed++;
      } catch (e) {
        console.error(`[rotate-key] ${name}:`, e instanceof Error ? e.message : e);
        r.failed++;
      }
    }
    return { ...r, status: r.failed ? "incomplete" : "done" };
  });
}

/** What can't be rebuilt. Logins, caches and chat are left out on purpose. */
export const BACKED_UP = ["cash", "snapshots", "journal", "briefs", "orders", "targets", "watchlist", "alerts", "stock-order", "stock-history"];

/**
 * Send the boxes, still encrypted, to the owner's Telegram: a copy that
 * survives losing the database. Open it with scripts/open-backup.mjs.
 */
export async function sendBackup(now = new Date()): Promise<"sent" | "no-new-key" | "nothing-to-save" | "rotate-first"> {
  // Without DATA_ENCRYPTION_KEY the owner may have no copy of the key, and the file would be useless.
  if (!hasDataKey()) return "no-new-key";
  const documents: Record<string, string> = {};
  for (const name of BACKED_UP) {
    const box = await readBox(name);
    if (!box) continue;
    if (!box.startsWith("v2.")) return "rotate-first";
    documents[name] = box;
  }
  const count = Object.keys(documents).length;
  if (!count) return "nothing-to-save";
  const date = melbourneDate(now);
  await sendFileToOwner(
    `portfolio-backup-${date}.json`,
    JSON.stringify({ format: "portfolio-backup", version: 1, createdAt: now.toISOString(), documents }),
    `🔒 Backup, ${date}. It only opens with your DATA_ENCRYPTION_KEY.`,
  );
  return "sent";
}
