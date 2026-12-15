import "server-only";
import { loadInsights } from "@/lib/analysis/load";
import { latestPrices, loadBuys } from "@/lib/journal/store";
import { loadSnapshots } from "@/lib/portfolio/snapshots";
import { shapeContext, type AiContext, type JournalData } from "./context";

export async function loadJournalData(): Promise<JournalData> {
  const buys = await loadBuys().catch(() => []);
  return { buys, prices: await latestPrices(buys) };
}

export async function buildContext(now = new Date(), maxAgeMs?: number): Promise<AiContext> {
  const [insights, snapshots, journal] = await Promise.all([loadInsights({ maxAgeMs }), loadSnapshots().catch(() => []), loadJournalData()]);
  return shapeContext(insights, snapshots, now, journal);
}
