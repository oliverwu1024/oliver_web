import { beforeEach, describe, expect, it, vi } from "vitest";

const isOwner = vi.fn();
const refreshRust = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/portfolio/refresh", () => ({ acquireRefreshSlot: async () => null }));
vi.mock("@/lib/desk/rust-pages", () => ({ refreshRust: () => refreshRust() }));

const { POST } = await import("@/app/api/portfolio/refresh/route");

const call = (origin?: string) =>
  POST(
    new Request("https://oliverwu1024.dev/api/portfolio/refresh", {
      method: "POST",
      headers: origin ? { origin } : {},
    }),
  );

describe("/api/portfolio/refresh", () => {
  beforeEach(() => {
    isOwner.mockReset().mockResolvedValue(true);
    refreshRust.mockReset().mockResolvedValue(true);
  });

  it("404s without an Origin header", async () => {
    expect((await call()).status).toBe(404);
  });

  it("404s from another site (CSRF)", async () => {
    expect((await call("https://evil.example")).status).toBe(404);
    expect((await call("https://oliverwu1024.dev.evil.example")).status).toBe(404);
    expect(refreshRust).not.toHaveBeenCalled();
  });

  it("404s for non-owners even from the same origin", async () => {
    isOwner.mockResolvedValue(false);
    expect((await call("https://oliverwu1024.dev")).status).toBe(404);
    expect(refreshRust).not.toHaveBeenCalled();
  });

  it("refreshes for the owner, and says so when Rust didn't", async () => {
    const res = await call("https://oliverwu1024.dev");
    expect([res.status, (await res.json()).ok]).toEqual([200, true]);
    expect(refreshRust).toHaveBeenCalledOnce();
    refreshRust.mockResolvedValue(false);
    expect((await (await call("https://oliverwu1024.dev")).json()).ok).toBe(false);
  });
});
