import "server-only";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { monthlyBudgetUsd, usageMonth } from "./pricing";

/** Running AI spend for the current month, stored encrypted as "ai-usage". */
export interface AiUsage {
  month: string;
  usd: number;
  calls: number;
  byTask: Record<string, number>;
}

const DOC = "ai-usage";

export async function loadUsage(now = new Date()): Promise<AiUsage> {
  const month = usageMonth(now);
  const u = await readEncrypted<AiUsage>(DOC).catch(() => null);
  if (!u || u.month !== month) return { month, usd: 0, calls: 0, byTask: {} };
  return u;
}

export async function recordUsage(task: string, usd: number): Promise<AiUsage> {
  const u = await loadUsage();
  u.usd += usd;
  u.calls += 1;
  u.byTask[task] = (u.byTask[task] ?? 0) + usd;
  await writeEncrypted(DOC, u);
  return u;
}

export async function spendStatus() {
  const u = await loadUsage();
  const budget = monthlyBudgetUsd();
  return { ...u, budget, remaining: Math.max(0, budget - u.usd), over: u.usd >= budget };
}
