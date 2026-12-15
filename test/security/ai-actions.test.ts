import { beforeEach, describe, expect, it, vi } from "vitest";

const isOwner = vi.fn();
const generateBrief = vi.fn();
const loadBriefs = vi.fn();
const ask = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/ai/briefs", () => ({ generateBrief: (k: string) => generateBrief(k), loadBriefs: () => loadBriefs() }));
vi.mock("@/lib/ai/chat", () => ({ ask: (t: unknown) => ask(t) }));

const { createBrief } = await import("@/app/portfolio/briefs/actions");
const { askClaude } = await import("@/app/portfolio/insights/actions");

const prev = { ok: false };
const form = (kind: string) => {
  const fd = new FormData();
  fd.set("kind", kind);
  return fd;
};

describe("AI server actions", () => {
  beforeEach(() => {
    isOwner.mockReset().mockResolvedValue(false);
    generateBrief.mockReset().mockResolvedValue({ mode: "ai", costUsd: 0.1 });
    loadBriefs.mockReset().mockResolvedValue([]);
    ask.mockReset().mockResolvedValue({ text: "hi", sources: [], costUsd: 0 });
  });

  it("non-owners can't spend money or read anything", async () => {
    expect(await createBrief(prev, form("asia"))).toEqual({ ok: false, message: "Not found." });
    expect(await askClaude([{ role: "user", text: "hi" }])).toEqual({ ok: false, message: "Not found." });
    expect(generateBrief).not.toHaveBeenCalled();
    expect(loadBriefs).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it("works for the owner", async () => {
    isOwner.mockResolvedValue(true);
    expect((await createBrief(prev, form("asia"))).ok).toBe(true);
    expect(await askClaude([{ role: "user", text: "hi" }])).toEqual({ ok: true, text: "hi", sources: [] });
  });

  it("rejects unknown brief types and rapid repeats", async () => {
    isOwner.mockResolvedValue(true);
    expect((await createBrief(prev, form("hourly"))).ok).toBe(false);
    loadBriefs.mockResolvedValue([{ createdAt: new Date().toISOString() }]);
    expect((await createBrief(prev, form("asia"))).ok).toBe(false);
    expect(generateBrief).not.toHaveBeenCalled();
  });
});
