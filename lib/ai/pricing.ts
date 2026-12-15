/**
 * Dollar cost of one Claude API call, from the response's `usage`.
 * Claude Opus 5.5 list prices (USD per million tokens). Cache writes use the
 * 5-minute TTL rate (1.25× input). Web searches are $10 per 1,000.
 */
export const MODEL = "claude-opus-5-5";

export const PRICE = {
  input: 4,
  output: 20,
  cacheWrite: 5,
  cacheRead: 0.2,
  webSearch: 0.01, // per search
} as const;

export interface UsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number | null } | null;
}

export function costUsd(u: UsageLike | null | undefined): number {
  if (!u) return 0;
  const m = 1_000_000;
  return (
    ((u.input_tokens ?? 0) * PRICE.input) / m +
    ((u.output_tokens ?? 0) * PRICE.output) / m +
    ((u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite) / m +
    ((u.cache_read_input_tokens ?? 0) * PRICE.cacheRead) / m +
    (u.server_tool_use?.web_search_requests ?? 0) * PRICE.webSearch
  );
}

/** Monthly cap in USD; AI_MONTHLY_BUDGET_USD overrides the $60 default. */
export function monthlyBudgetUsd(): number {
  const v = Number(process.env.AI_MONTHLY_BUDGET_USD);
  return Number.isFinite(v) && v >= 0 && process.env.AI_MONTHLY_BUDGET_USD?.trim() ? v : 60;
}

/** Billing month in Melbourne time, e.g. "2026-12". */
export function usageMonth(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit" })
    .format(d)
    .slice(0, 7);
}
