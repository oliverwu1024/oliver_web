import "server-only";
import { loadInsights } from "@/lib/analysis/load";
import { loadSnapshots } from "@/lib/portfolio/snapshots";
import { shapeContext, type AiContext } from "./context";

export async function buildContext(now = new Date()): Promise<AiContext> {
  const [insights, snapshots] = await Promise.all([loadInsights(), loadSnapshots().catch(() => [])]);
  return shapeContext(insights, snapshots, now);
}
