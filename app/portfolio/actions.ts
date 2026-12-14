"use server";

import { revalidatePath, updateTag } from "next/cache";
import { isOwner } from "@/lib/portfolio/access";
import { getRedis, MARKET_DATA_TAG } from "@/lib/portfolio/redis";
import { takeSnapshot } from "@/lib/portfolio/snapshots";

export interface RefreshState {
  ok: boolean;
  message: string;
}

/** Zerion's free plan is ~300 requests/day; a full refresh costs ~10. */
const COOLDOWN_SECONDS = 60;
const LOCK_KEY = "portfolio:refresh-lock";
let localLockUntil = 0; // fallback when Redis isn't configured (dev)

export async function refreshPortfolio(): Promise<RefreshState> {
  // Server actions are public POST endpoints — re-check the owner.
  if (!(await isOwner())) return { ok: false, message: "Not found." };

  const redis = getRedis();
  if (redis) {
    const acquired = await redis.set(LOCK_KEY, Date.now(), { nx: true, ex: COOLDOWN_SECONDS });
    if (acquired !== "OK") {
      const ttl = await redis.ttl(LOCK_KEY);
      return { ok: false, message: `Just refreshed — try again in ${Math.max(ttl, 1)}s` };
    }
  } else {
    const now = Date.now();
    if (now < localLockUntil) {
      return { ok: false, message: `Just refreshed — try again in ${Math.ceil((localLockUntil - now) / 1000)}s` };
    }
    localLockUntil = now + COOLDOWN_SECONDS * 1000;
  }

  updateTag(MARKET_DATA_TAG);
  revalidatePath("/portfolio", "layout");
  return { ok: true, message: "Refreshed" };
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
