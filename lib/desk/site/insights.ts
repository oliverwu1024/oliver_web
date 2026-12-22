"use server";

import { revalidatePath } from "next/cache";
import { ask, type ChatTurn } from "@/lib/ai/chat";
import { AiUnavailable } from "@/lib/ai/client";
import { isOwner } from "@/lib/portfolio/access";
import { validateTargets } from "@/lib/analysis/allocation";
import { saveTargets } from "@/lib/analysis/targets-store";
import type { ActionState } from "@/lib/portfolio/cash-shared";

/** Server actions are public POST endpoints — every one re-checks the owner. */
const DENIED: ActionState = { ok: false, message: "Not found." };

/** Form fields: repeated `key` and `pct` pairs (one per row). Empty rows are ignored. */
export async function updateTargets(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  const keys = fd.getAll("key").map((v) => String(v).slice(0, 20));
  const pcts = fd.getAll("pct").map((v) => String(v).slice(0, 10));
  if (keys.length > 40 || keys.length !== pcts.length) return { ok: false, message: "Invalid form." };

  const raw: Record<string, string> = {};
  keys.forEach((k, i) => {
    const key = k.trim();
    if (!key && !pcts[i].trim()) return;
    raw[key || "(blank)"] = pcts[i] || "0";
  });
  const v = validateTargets(raw);
  if (!v.ok) return { ok: false, message: v.error };

  await saveTargets(v.targets);
  revalidatePath("/portfolio/insights");
  return { ok: true, message: Object.keys(v.targets).length ? "Targets saved." : "Targets cleared." };
}

export type AskResult =
  | { ok: true; text: string; sources: { title: string; url: string }[] }
  | { ok: false; message: string };

/** One question to Claude, with the earlier turns of this conversation. */
export async function askClaude(turns: ChatTurn[]): Promise<AskResult> {
  if (!(await isOwner())) return { ok: false, message: "Not found." };
  if (!Array.isArray(turns) || turns.length > 100) return { ok: false, message: "Invalid question." };
  try {
    const a = await ask(turns);
    return { ok: true, text: a.text, sources: a.sources };
  } catch (e) {
    if (e instanceof AiUnavailable) return { ok: false, message: `${e.message}.` };
    console.error("[ask]", e);
    return { ok: false, message: "Something went wrong. Try again." };
  }
}
