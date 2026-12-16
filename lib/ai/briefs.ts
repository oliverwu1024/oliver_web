import "server-only";
import { randomUUID } from "node:crypto";
import type { BetaContentBlock, BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { BRIEF_META, BRIEF_SYSTEM, splitBriefText, stockShareFor, templateBrief, type Brief, type BriefKind } from "./briefs-shared";
import { AiUnavailable, assertCanSpend, callClaude, deadline, sourcesOf, textOf } from "./client";
import type { AiContext } from "./context";
import { buildContext } from "./load-context";
import { getNews, headlinesForAi } from "@/lib/news/load";
import { splitStocks } from "@/lib/news/weights";

type Headlines = ReturnType<typeof headlinesForAi>;

const DOC = "briefs";
const KEEP = 90;
const MAX_CONTINUES = 4;

export async function loadBriefs(): Promise<Brief[]> {
  const b = await readEncrypted<Brief[]>(DOC);
  return Array.isArray(b) ? b : [];
}

export async function markDelivered(id: string): Promise<void> {
  await writeEncrypted(DOC, (await loadBriefs()).map((b) => (b.id === id ? { ...b, delivered: true } : b)));
}

async function saveBrief(brief: Brief): Promise<void> {
  const all = await loadBriefs();
  await writeEncrypted(DOC, [brief, ...all].slice(0, KEEP));
}

export function userPrompt(kind: BriefKind, ctx: AiContext, news: Headlines): string {
  return [
    `Write the "${BRIEF_META[kind].label}" brief. ${BRIEF_META[kind].focus}`,
    `Current time: ${ctx.melbourneTime} (Melbourne).`,
    ctx.demoData ? "Note: the holdings below are demo placeholders, not real money. Say so in one line." : "",
    `<portfolio_json>\n${JSON.stringify(ctx)}\n</portfolio_json>`,
    news.length ? `<headlines>\n${JSON.stringify(news)}\n</headlines>` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function writeWithClaude(kind: BriefKind, ctx: AiContext, news: Headlines) {
  const meta = BRIEF_META[kind];
  const messages: BetaMessageParam[] = [{ role: "user", content: userPrompt(kind, ctx, news) }];
  const content: BetaContentBlock[] = [];
  let cost = 0;
  let container: string | undefined;
  const signal = deadline();
  for (let i = 0; ; i++) {
    const { message, costUsd } = await callClaude({
      task: meta.task,
      system: BRIEF_SYSTEM,
      messages,
      tools: [{ type: "web_search_20260318", name: "web_search", max_uses: meta.webSearches }],
      container,
      signal,
    });
    cost += costUsd;
    content.push(...message.content);
    container = message.container?.id ?? container;
    // Long server-tool turns pause; send the turn back unchanged to continue it.
    if (message.stop_reason !== "pause_turn" || i >= MAX_CONTINUES) break;
    messages.push({ role: "assistant", content: message.content });
  }
  const text = textOf(content).trim();
  if (!text) throw new AiUnavailable("error", "Claude returned an empty brief");
  return { ...splitBriefText(text, meta.label), sources: sourcesOf(content), costUsd: cost };
}

/**
 * Generate one brief, archive it and return it. When Claude can't be used
 * (no key, budget reached, API error) it falls back to a numbers-only brief,
 * so a scheduled brief always arrives.
 */
export async function generateBrief(
  kind: BriefKind,
  opts: { now?: Date; scheduled?: boolean } = {},
): Promise<Brief> {
  const now = opts.now ?? new Date();
  const ctx = await buildContext(now, opts.scheduled ? 60 * 60_000 : undefined);
  const base = { ...(opts.scheduled ? { scheduled: true } : {}), id: randomUUID(), createdAt: now.toISOString() };
  let brief: Brief;
  try {
    await assertCanSpend(); // skip the news fetch when we already know we can't call
    const assets = [
      ...ctx.radar.map((r) => ({ market: r.market, symbol: r.asset, name: r.name })),
      ...ctx.stablecoins.map((s) => ({ market: "crypto" as const, symbol: s.asset, name: s.asset })),
    ];
    const news = headlinesForAi(
      await getNews(assets, kind === "weekly" || kind === "monthly" || kind === "preview" ? 24 * 7 : 36),
      stockShareFor(kind),
      splitStocks(
        ctx.stockPositions.map((p) => ({ ...p, etf: p.type === "ETF" })),
        assets.filter((a) => a.market === "stock"),
      ),
    );
    brief = { ...base, kind, mode: "ai", ...(await writeWithClaude(kind, ctx, news)) };
  } catch (e) {
    if (!(e instanceof AiUnavailable)) console.warn("[ai] brief failed", e);
    const note = e instanceof AiUnavailable ? e.message : "The AI writer failed unexpectedly";
    brief = { ...base, ...templateBrief(kind, ctx, note) };
  }
  await saveBrief(brief);
  return brief;
}
