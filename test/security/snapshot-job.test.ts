import { beforeEach, expect, it, vi } from "vitest";

const takeSnapshot = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/portfolio/snapshots", () => ({ takeSnapshot: () => takeSnapshot(), melbourneDate: () => "2026-12-16", loadSnapshots: async () => [] }));
vi.mock("@/auth", () => ({ auth: async () => null }));
const { POST } = await import("@/app/api/jobs/[job]/route");
const run = (secret: string) => POST(new Request("https://x.test/api/jobs/snapshot", { method: "POST", headers: { authorization: `Bearer ${secret}` } }), { params: Promise.resolve({ job: "snapshot" }) });

beforeEach(() => {
  for (const [k, v] of Object.entries({ JOBS_SECRET: "jobs-secret", TELEGRAM_BOT_TOKEN: "t", ALLOWED_TELEGRAM_USER_ID: "42", RUST_JOBS: "" })) vi.stubEnv(k, v);
  takeSnapshot.mockReset().mockResolvedValue({ status: "saved", date: "2026-12-16", partial: false });
});

it("saves for the worker, and for nobody else", async () => {
  expect((await run("wrong")).status).toBe(404);
  expect(takeSnapshot).not.toHaveBeenCalled();
  expect(await (await run("jobs-secret")).json()).toEqual({ status: "saved", partial: false });
});
