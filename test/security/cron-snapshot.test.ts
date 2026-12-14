import { beforeEach, describe, expect, it, vi } from "vitest";

const takeSnapshot = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/portfolio/snapshots", () => ({ takeSnapshot: () => takeSnapshot() }));

const { GET } = await import("@/app/api/cron/snapshot/route");

const call = (authorization?: string) =>
  GET(new Request("https://example.test/api/cron/snapshot", { headers: authorization ? { authorization } : {} }));

describe("/api/cron/snapshot (Vercel Cron only)", () => {
  beforeEach(() => {
    takeSnapshot.mockReset().mockResolvedValue({ status: "saved", date: "2026-12-15", partial: false });
    vi.stubEnv("CRON_SECRET", "s3cret-value");
  });

  it("404s without a secret", async () => {
    expect((await call()).status).toBe(404);
    expect(takeSnapshot).not.toHaveBeenCalled();
  });

  it("404s with the wrong secret, including same-length guesses", async () => {
    expect((await call("Bearer wrong")).status).toBe(404);
    expect((await call("Bearer s3cret-valuX")).status).toBe(404);
    expect((await call("s3cret-value")).status).toBe(404);
    expect(takeSnapshot).not.toHaveBeenCalled();
  });

  it("404s for everyone if CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(404);
    expect((await call("Bearer undefined")).status).toBe(404);
  });

  it("runs with the right secret and never returns amounts", async () => {
    const res = await call("Bearer s3cret-value");
    expect(res.status).toBe(200);
    expect(takeSnapshot).toHaveBeenCalledOnce();
    expect(Object.keys(await res.json()).sort()).toEqual(["date", "partial", "status"]);
  });
});
