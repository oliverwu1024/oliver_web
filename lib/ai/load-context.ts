import "server-only";
import { loadInsights } from "@/lib/analysis/load";
import { loadSnapshots } from "@/lib/portfolio/snapshots";
import { shapeContext, type AiContext } from "./context";

export async function buildContext(now = new Date(), maxAgeMs?: number): Promise<AiContext> {
  const [insights, snapshots] = await Promise.all([loadInsights({ maxAgeMs }), loadSnapshots().catch(() => [])]);
  return shapeContext(insights, snapshots, now);
}
