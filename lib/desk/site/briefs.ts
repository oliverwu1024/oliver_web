"use server";

import { revalidatePath } from "next/cache";
import { generateBrief, loadBriefs } from "@/lib/ai/briefs";
import { BRIEF_META, isBriefKind } from "@/lib/ai/briefs-shared";
import { isOwner } from "@/lib/portfolio/access";
import type { ActionState } from "@/lib/portfolio/cash-shared";

const COOLDOWN_MS = 60_000;

/** Server actions are public POST endpoints — this re-checks the owner before spending anything. */
export async function createBrief(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return { ok: false, message: "Not found." };
  const kind = fd.get("kind");
  if (!isBriefKind(kind)) return { ok: false, message: "Pick a brief type." };

  try {
    const [latest] = await loadBriefs();
    if (latest && Date.now() - Date.parse(latest.createdAt) < COOLDOWN_MS) {
      return { ok: false, message: "A brief was just created. Wait a minute before the next one." };
    }
    const b = await generateBrief(kind);
    revalidatePath("/portfolio/briefs");
    return b.mode === "ai"
      ? { ok: true, message: `${BRIEF_META[kind].label} brief ready ($${b.costUsd.toFixed(2)}).` }
      : { ok: true, message: `Saved a numbers-only brief: ${b.note}.` };
  } catch (e) {
    console.error("[briefs]", e);
    return { ok: false, message: "Could not create the brief." };
  }
}
