import { beforeEach, describe, expect, it, vi } from "vitest";

const isOwner = vi.fn();
const loadAccounts = vi.fn();
const saveAccounts = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/portfolio/cash-store", () => ({
  loadAccounts: () => loadAccounts(),
  saveAccounts: (a: unknown) => saveAccounts(a),
}));

const { addAccount, updateAccount, deleteAccount } = await import("@/app/portfolio/cash/actions");

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const valid = { bank: "Test Bank", name: "Savings", type: "Savings", currency: "AUD", amount: "1000" };
const prev = { ok: false, message: "" };

describe("cash server actions (public POST endpoints)", () => {
  beforeEach(() => {
    isOwner.mockReset().mockResolvedValue(false);
    loadAccounts.mockReset().mockResolvedValue([{ id: "a1", ...valid, amount: 1000, note: "", updatedAt: 0 }]);
    saveAccounts.mockReset();
  });

  it("non-owners can't add, edit or delete — and nothing is read or written", async () => {
    expect((await addAccount(prev, form(valid))).ok).toBe(false);
    expect((await updateAccount(prev, form({ ...valid, id: "a1" }))).ok).toBe(false);
    expect((await deleteAccount("a1")).ok).toBe(false);
    expect(loadAccounts).not.toHaveBeenCalled();
    expect(saveAccounts).not.toHaveBeenCalled();
  });

  it("the denial reveals nothing", async () => {
    expect(await deleteAccount("a1")).toEqual({ ok: false, message: "Not found." });
  });

  it("the owner can add an account", async () => {
    isOwner.mockResolvedValue(true);
    expect((await addAccount(prev, form(valid))).ok).toBe(true);
    expect(saveAccounts).toHaveBeenCalledOnce();
  });

  it("rejects malformed input even from the owner", async () => {
    isOwner.mockResolvedValue(true);
    expect((await addAccount(prev, form({ ...valid, currency: "XXX" }))).ok).toBe(false);
    expect((await addAccount(prev, form({ ...valid, amount: "1e20" }))).ok).toBe(false);
    expect(saveAccounts).not.toHaveBeenCalled();
  });
});
