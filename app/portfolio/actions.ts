"use server";

import { revalidatePath } from "next/cache";
import { isOwner } from "@/lib/portfolio/access";
import { takeSnapshot } from "@/lib/portfolio/snapshots";

export interface RefreshState {
  ok: boolean;
  message: string;
}

/** Save (or update) today's snapshot on demand. */
export async function snapshotNow(): Promise<RefreshState> {
  if (!(await isOwner())) return { ok: false, message: "Not found." };
  try {
    const r = await takeSnapshot();
    if (r.status === "skipped") return { ok: false, message: r.reason };
    revalidatePath("/portfolio", "layout");
    return {
      ok: true,
      message: r.partial ? `Saved ${r.date} (incomplete — some sources failed)` : `Saved ${r.date}`,
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not save snapshot" };
  }
}
