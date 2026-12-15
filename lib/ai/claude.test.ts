import { beforeEach, describe, expect, it, vi } from "vitest";
import { insights, reply, text } from "@/test/ai-fixtures";

// In-memory stand-ins for the encrypted store and the portfolio.
const docs = new Map<string, unknown>();
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => structuredClone(docs.get(k) ?? null),
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));
vi.mock("@/lib/analysis/load", () => ({ loadInsights: async () => insights }));
vi.mock("@/lib/portfolio/snapshots", () => ({ loadSnapshots: async () => [] }));

const { __setClientForTests } = await import("./client");
const { generateBrief, loadBriefs } = await import("./briefs");
const { ask, CHAT_TOOLS, makeToolRunner } = await import("./chat");
const { loadUsage } = await import("./usage-store");

// Snapshot each request: the loops keep appending to the same messages array.
const replies: unknown[] = [];
const requests: Record<string, unknown>[] = [];
const create = async (body: Record<string, unknown>) => {
  requests.push(structuredClone(body));
  const next = replies.shift();
  if (next instanceof Error) throw next;
  return next;
};

beforeEach(() => {
  docs.clear();
  replies.length = 0;
  requests.length = 0;
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  vi.stubEnv("AI_MONTHLY_BUDGET_USD", "40");
  vi.stubGlobal("fetch", async () => new Response("", { status: 503 })); // no news feeds, no network
  vi.spyOn(console, "warn").mockImplementation(() => {});
  __setClientForTests({ beta: { messages: { create } } });
});

describe("briefs", () => {
  it("writes, archives and bills an AI brief", async () => {
    const cite = { type: "web_search_result_location", url: "https://example.com/a", title: "A" };
    replies.push(reply([text("# Title\n## Markets\n"), text("- up", [cite, cite]), text("\n=== TELEGRAM ===\nshort")]));
    const b = await generateBrief("asia");
    expect(b).toMatchObject({ mode: "ai", title: "Title", telegram: "short", sources: [{ title: "A", url: "https://example.com/a" }] });
    expect(b.costUsd).toBeCloseTo(0.08);
    expect((await loadBriefs())[0].id).toBe(b.id);
    expect(await loadUsage()).toMatchObject({ calls: 1 });
    expect(requests[0]).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", output_config: { effort: "medium" } });
  });

  it("continues a paused turn by sending it back unchanged", async () => {
    const paused = [{ type: "server_tool_use", id: "s1", name: "web_search", input: {} }];
    replies.push(reply(paused, "pause_turn"), reply([text("# T\nbody")]));
    const b = await generateBrief("weekly");
    expect(b.title).toBe("T");
    expect(b.costUsd).toBeCloseTo(0.16);
    expect((requests[1].messages as unknown[])[1]).toEqual({ role: "assistant", content: paused });
  });

  it.each([
    ["no key", () => vi.stubEnv("ANTHROPIC_API_KEY", ""), 0],
    ["budget reached", () => vi.stubEnv("AI_MONTHLY_BUDGET_USD", "0"), 0],
    ["API failure", () => void replies.push(new Error("boom")), 1],
    ["refusal", () => void replies.push(reply([], "refusal")), 1],
  ])("falls back to numbers only: %s", async (_, arrange, calls) => {
    arrange();
    const b = await generateBrief("us-close");
    expect(b.mode).toBe("template");
    expect(b.note).toBeTruthy();
    expect(requests).toHaveLength(calls);
    expect(await loadBriefs()).toHaveLength(1);
  });

  it("stops calling once recorded spend passes the cap", async () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "0.05");
    replies.push(reply([text("# One\nx")]), reply([text("# Two\nx")]));
    expect((await generateBrief("asia")).mode).toBe("ai"); // costs $0.08
    expect((await generateBrief("asia")).mode).toBe("template");
    expect(requests).toHaveLength(1);
  });
});

describe("chat", () => {
  it("runs a tool and feeds the result back", async () => {
    replies.push(
      reply([{ type: "tool_use", id: "t1", name: "plan_deploy", input: { amount_usd: 1000 } }], "tool_use"),
      reply([text("Buy ETH.")]),
    );
    const a = await ask([{ role: "user", text: "Deploy $1000?" }]);
    expect(a.text).toBe("Buy ETH.");
    const last = (requests[1].messages as { content: { tool_use_id: string; content: string }[] }[])[2];
    expect(last.content[0].tool_use_id).toBe("t1");
    const { plan } = JSON.parse(last.content[0].content);
    expect(plan.reduce((s: number, l: { amountUsd: number }) => s + l.amountUsd, 0)).toBeCloseTo(1000);
  });

  it("reports a failed tool to Claude instead of crashing", async () => {
    replies.push(reply([{ type: "tool_use", id: "t1", name: "sell_everything", input: {} }], "tool_use"), reply([text("No.")]));
    await ask([{ role: "user", text: "sell" }]);
    const last = (requests[1].messages as { content: { is_error: boolean }[] }[])[2];
    expect(last.content[0].is_error).toBe(true);
  });

  it("gives up after a bounded number of steps", async () => {
    for (let i = 0; i < 20; i++) replies.push(reply([{ type: "tool_use", id: `t${i}`, name: "get_portfolio", input: {} }], "tool_use"));
    await ask([{ role: "user", text: "loop" }]);
    expect(requests).toHaveLength(8);
  });

  it("offers only the known read-only tools and validates their inputs", async () => {
    expect(CHAT_TOOLS.map((t) => ("name" in t ? t.name : t.type)).sort()).toEqual([
      "get_headlines", "get_indicators", "get_portfolio", "get_recent_briefs", "plan_deploy", "web_search",
    ]);
    const run = makeToolRunner();
    await expect(run("get_indicators", { symbol: "../x", market: "crypto" })).rejects.toThrow();
    await expect(run("get_indicators", { symbol: "BTC", market: "forex" })).rejects.toThrow();
    await expect(run("plan_deploy", { amount_usd: -5 })).rejects.toThrow();
  });
});
