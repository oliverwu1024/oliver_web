import { beforeEach, describe, expect, it, vi } from "vitest";

const askRust = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/desk/rust-jobs", () => ({ askRust: (job: string) => askRust(job) }));

const { GET } = await import("@/app/api/cron/snapshot/route");

const call = (authorization?: string) =>
  GET(new Request("https://example.test/api/cron/snapshot", { headers: authorization ? { authorization } : {} }));

describe("/api/cron/snapshot (Vercel Cron only)", () => {
  beforeEach(() => {
    askRust.mockReset().mockResolvedValue({ status: "saved", partial: false, by: "rust" });
    vi.stubEnv("CRON_SECRET", "s3cret-value");
  });

  it("404s without a secret", async () => {
    expect((await call()).status).toBe(404);
    expect(askRust).not.toHaveBeenCalled();
  });

  it("404s with the wrong secret, including same-length guesses", async () => {
    expect((await call("Bearer wrong")).status).toBe(404);
    expect((await call("Bearer s3cret-valuX")).status).toBe(404);
    expect((await call("s3cret-value")).status).toBe(404);
    expect(askRust).not.toHaveBeenCalled();
  });

  it("404s for everyone if CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(404);
    expect((await call("Bearer undefined")).status).toBe(404);
  });

  it("asks Rust with the right secret, and never returns amounts", async () => {
    const res = await call("Bearer s3cret-value");
    expect(res.status).toBe(200);
    expect(askRust).toHaveBeenCalledExactlyOnceWith("snapshot");
    expect(Object.keys(await res.json()).sort()).toEqual(["by", "partial", "status"]);
  });

  it("says it failed when Rust didn't save", async () => {
    askRust.mockRejectedValue(new Error("Rust /api/jobs/snapshot responded 502"));
    const res = await call("Bearer s3cret-value");
    expect([res.status, await res.json()]).toEqual([500, { status: "error" }]);
  });
});
