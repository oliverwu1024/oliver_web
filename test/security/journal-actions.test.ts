import { beforeEach, describe, expect, it, vi } from "vitest";

const docs = new Map<string, unknown>();
const isOwner = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/portfolio/snapshots", () => ({ melbourneDate: () => "2026-12-15" }));
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => structuredClone(docs.get(k) ?? null),
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));
const { deleteBuy, saveBuy, unwatch, watch } = await import("@/app/portfolio/journal/actions");

const prev = { ok: false };
const form = (o: Record<string, string> = {}) => {
  const fd = new FormData();
  const all = { market: "crypto", symbol: "BTC", date: "2026-12-01", qty: "1", price: "100", currency: "USD", thesis: "why", ...o };
  for (const [k, v] of Object.entries(all)) fd.set(k, v);
  return fd;
};
const buys = () => (docs.get("journal") ?? []) as { id: string; price: number; date: string; usdRate: number }[];

describe("journal and watchlist actions", () => {
  beforeEach(() => {
    docs.clear();
    isOwner.mockReset().mockResolvedValue(true);
  });

  it("non-owners can't change anything", async () => {
    isOwner.mockResolvedValue(false);
    for (const r of [await saveBuy(prev, form()), await deleteBuy("x"), await watch(prev, form())]) {
      expect(r).toEqual({ ok: false, message: "Not found." });
    }
    await unwatch("crypto", "BTC");
    expect(docs.size).toBe(0);
  });

  it("adds, edits and deletes a buy, newest date first", async () => {
    await saveBuy(prev, form());
    await saveBuy(prev, form({ date: "2026-12-10" }));
    expect(buys().map((b) => b.date)).toEqual(["2026-12-10", "2026-12-01"]);
    const { id } = buys()[0];
    expect((await saveBuy(prev, form({ id, price: "200" }))).ok).toBe(true);
    expect(buys()).toHaveLength(2);
    expect(buys().find((b) => b.id === id)?.price).toBe(200);
    expect((await deleteBuy(id)).ok).toBe(true);
    expect((await deleteBuy(id)).ok).toBe(false);
    expect((await saveBuy(prev, form({ id }))).ok).toBe(false);
    expect(buys()).toHaveLength(1);
  });

  it("uses the exchange rate from the day of the buy, and refuses to guess one", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toContain("/2026-12-01?base=AUD");
      return Response.json({ rates: { USD: 0.65 } });
    });
    await saveBuy(prev, form({ currency: "AUD" }));
    expect(buys()[0].usdRate).toBe(0.65);
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    expect((await saveBuy(prev, form({ currency: "TWD" }))).ok).toBe(false);
    expect(buys()).toHaveLength(1);
  });

  it("watches and unwatches", async () => {
    expect((await watch(prev, form({ market: "stock", symbol: "nvda" }))).ok).toBe(true);
    expect((await watch(prev, form({ market: "fx" }))).ok).toBe(false);
    expect(docs.get("watchlist")).toMatchObject([{ market: "stock", symbol: "NVDA" }]);
    await unwatch("stock", "NVDA");
    expect(docs.get("watchlist")).toEqual([]);
  });
});
