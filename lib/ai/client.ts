import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlock, BetaMessage, BetaMessageParam, BetaToolUnion } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { costUsd, monthlyBudgetUsd, MODEL } from "./pricing";
import { loadUsage, recordUsage } from "./usage-store";

/**
 * The one place that talks to the Claude API. Every call:
 *  - checks the monthly spend cap first (AI_MONTHLY_BUDGET_USD, default $40),
 *  - runs Claude Opus 5.5 with adaptive thinking (always on for this model) at
 *    the task's effort level,
 *  - caches the frozen system prompt,
 *  - opts into server-side fallbacks, so a policy decline is retried on the
 *    model's default fallback inside the same call,
 *  - records what it cost.
 * The model only ever gets read-only tools; nothing it says can change data.
 */

export type AiTask = "brief-daily" | "brief-weekly" | "brief-monthly" | "chat";
type Effort = "low" | "medium" | "high";

const TASKS: Record<AiTask, { effort: Effort; maxTokens: number }> = {
  "brief-daily": { effort: "medium", maxTokens: 12000 },
  "brief-weekly": { effort: "high", maxTokens: 16000 },
  "brief-monthly": { effort: "high", maxTokens: 16000 },
  chat: { effort: "medium", maxTokens: 8000 },
};

export type AiUnavailableReason = "no-key" | "budget" | "refusal" | "error";

export class AiUnavailable extends Error {
  constructor(
    public reason: AiUnavailableReason,
    message: string,
  ) {
    super(message);
    this.name = "AiUnavailable";
  }
}

export function aiConfigured(): boolean {
  return !!process.env.ANTHROPIC_API_KEY?.trim();
}

let client: Anthropic | null = null;
function getClient(): Anthropic {
  // Explicit key only: on the server we never want the SDK to fall back to a
  // developer's local `ant auth login` profile.
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 });
  return client;
}

/** Test hook: swap in a fake client. */
export function __setClientForTests(c: unknown) {
  client = c as Anthropic | null;
}

export interface CallOptions {
  task: AiTask;
  system: string;
  messages: BetaMessageParam[];
  tools?: BetaToolUnion[];
  /** Code-execution container from an earlier response in the same loop (web search filtering uses one). */
  container?: string;
  /** Deadline for the whole job, retries included. */
  signal?: AbortSignal;
}

/** Vercel stops a function at 300s; give up earlier so there is time to save and send a fallback. */
export const deadline = () => AbortSignal.timeout(240_000);

export interface CallResult {
  message: BetaMessage;
  costUsd: number;
}

export async function assertCanSpend(): Promise<void> {
  if (!aiConfigured()) throw new AiUnavailable("no-key", "ANTHROPIC_API_KEY is not set");
  const used = await loadUsage();
  const budget = monthlyBudgetUsd();
  if (used.usd >= budget) {
    throw new AiUnavailable("budget", `Monthly AI budget reached ($${used.usd.toFixed(2)} of $${budget})`);
  }
}

/** One Messages API request. Callers loop for tool use / pause_turn. */
export async function callClaude(opts: CallOptions): Promise<CallResult> {
  await assertCanSpend();
  const t = TASKS[opts.task];
  let message: BetaMessage;
  try {
    message = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: t.maxTokens,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: t.effort },
      system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
      messages: opts.messages,
      ...(opts.tools?.length ? { tools: opts.tools } : {}),
      ...(opts.container ? { container: opts.container } : {}),
    }, { signal: opts.signal });
  } catch (e) {
    if (e instanceof Anthropic.APIError) {
      console.warn(`[ai] ${opts.task} failed: ${e.status} ${e.message}`);
      throw new AiUnavailable("error", `Claude API error ${e.status ?? ""}`.trim());
    }
    throw new AiUnavailable("error", e instanceof Error ? e.message : "Claude API call failed");
  }

  const cost = costUsd(message.usage);
  await recordUsage(opts.task, cost).catch((e) => console.warn("[ai] could not record usage", e));

  if (message.stop_reason === "refusal") {
    throw new AiUnavailable("refusal", "Claude declined this request");
  }
  return { message, costUsd: cost };
}

/** Concatenate the text blocks of a response. */
export function textOf(content: BetaContentBlock[]): string {
  return content
    .filter((b): b is Extract<BetaContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/** Unique cited web sources across text blocks, in first-cited order. */
export function sourcesOf(content: BetaContentBlock[], max = 12): { title: string; url: string }[] {
  const seen = new Map<string, string>();
  for (const b of content) {
    if (b.type !== "text" || !b.citations) continue;
    for (const c of b.citations) {
      if (c.type === "web_search_result_location" && /^https?:\/\//.test(c.url) && !seen.has(c.url)) {
        seen.set(c.url, c.title ?? new URL(c.url).hostname);
      }
    }
  }
  return [...seen].slice(0, max).map(([url, title]) => ({ url, title }));
}
