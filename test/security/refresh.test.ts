import { beforeEach, describe, expect, it, vi } from "vitest";

const isOwner = vi.fn();
const revalidateTag = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidateTag: (...a: unknown[]) => revalidateTag(...a) }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/portfolio/refresh", () => ({ acquireRefreshSlot: async () => null }));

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
    revalidateTag.mockReset();
  });

  it("404s without an Origin header", async () => {
    expect((await call()).status).toBe(404);
  });

  it("404s from another site (CSRF)", async () => {
    expect((await call("https://evil.example")).status).toBe(404);
    expect((await call("https://oliverwu1024.dev.evil.example")).status).toBe(404);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it("404s for non-owners even from the same origin", async () => {
    isOwner.mockResolvedValue(false);
    expect((await call("https://oliverwu1024.dev")).status).toBe(404);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it("refreshes for the owner", async () => {
    const res = await call("https://oliverwu1024.dev");
    expect(res.status).toBe(200);
    expect(revalidateTag).toHaveBeenCalledOnce();
  });
});
