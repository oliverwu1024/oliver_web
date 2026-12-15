import "server-only";
import { generateBrief, loadBriefs, markDelivered } from "@/lib/ai/briefs";
import type { Brief, BriefKind } from "@/lib/ai/briefs-shared";
import { sendToOwner } from "./api";

const RECENT_MS = 3 * 60 * 60_000;

export const sendBrief = (b: Brief, silent = false) =>
  sendToOwner(b.telegram, { silent, link: { text: "Full brief", path: "/desk?page=briefs" } });

/**
 * Write and send a scheduled brief. Safe to call twice: a retry re-sends a
 * brief that was written but not delivered, and never pays for a second one.
 */
export async function runBriefJob(kind: BriefKind, now = Date.now()): Promise<"sent" | "already-sent"> {
  const existing = (await loadBriefs()).find(
    (b) => b.scheduled && b.kind === kind && now - Date.parse(b.createdAt) < RECENT_MS,
  );
  if (existing?.delivered) return "already-sent";
  const brief = existing ?? (await generateBrief(kind, { scheduled: true }));
  await sendBrief(brief, kind === "us-pre"); // lands around midnight in Melbourne
  await markDelivered(brief.id);
  return "sent";
}
