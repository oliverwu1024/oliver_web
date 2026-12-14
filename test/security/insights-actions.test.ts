import { beforeEach, describe, expect, it, vi } from "vitest";

const isOwner = vi.fn();
const saveTargets = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/analysis/targets-store", () => ({ saveTargets: (t: unknown) => saveTargets(t) }));

const { updateTargets } = await import("@/app/portfolio/insights/actions");

const form = (rows: [string, string][]) => {
  const fd = new FormData();
  for (const [k, p] of rows) {
    fd.append("key", k);
    fd.append("pct", p);
  }
  return fd;
};
const prev = { ok: false, message: "" };

describe("updateTargets server action", () => {
  beforeEach(() => {
    isOwner.mockReset().mockResolvedValue(false);
    saveTargets.mockReset();
  });

  it("non-owners can't change targets and learn nothing", async () => {
    expect(await updateTargets(prev, form([["BTC", "100"]]))).toEqual({ ok: false, message: "Not found." });
    expect(saveTargets).not.toHaveBeenCalled();
  });

  it("saves valid targets for the owner", async () => {
    isOwner.mockResolvedValue(true);
    const r = await updateTargets(prev, form([["btc", "60"], ["ETH", "30"], ["CASH", "10"], ["", ""]]));
    expect(r.ok).toBe(true);
    expect(saveTargets).toHaveBeenCalledWith({ BTC: 60, ETH: 30, CASH: 10 });
  });

  it("rejects totals that aren't 100% and malformed rows", async () => {
    isOwner.mockResolvedValue(true);
    expect((await updateTargets(prev, form([["BTC", "60"]]))).ok).toBe(false);
    expect((await updateTargets(prev, form([["", "100"]]))).ok).toBe(false);
    expect((await updateTargets(prev, form([["BAD KEY!", "100"]]))).ok).toBe(false);
    expect(saveTargets).not.toHaveBeenCalled();
  });

  it("rejects oversized forms", async () => {
    isOwner.mockResolvedValue(true);
    const rows = Array.from({ length: 41 }, (_, i): [string, string] => [`T${i}`, "1"]);
    expect((await updateTargets(prev, form(rows))).ok).toBe(false);
  });
});
