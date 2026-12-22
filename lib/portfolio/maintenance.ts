import "server-only";
import { withLock } from "./once";
import { hasDataKey, listDocuments, relock } from "./secure-store";

/** Key rotation. Works on encrypted boxes and reports counts only. The weekly backup is the Rust server's. */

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
