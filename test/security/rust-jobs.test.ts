import { beforeEach, expect, it, vi } from "vitest";

const ran: string[] = [];
vi.mock("next/server", async (real) => ({ ...(await real<object>()), connection: async () => {} }));
vi.mock("@/lib/alerts/run", () => ({ runAlerts: async () => (ran.push("site alerts"), 2) }));
vi.mock("@/lib/alerts/run-bot", () => ({ runBotAlerts: async () => (ran.push("site bot"), 0) }));
vi.mock("@/lib/schwab/scheduled", () => ({ runScheduled: async () => (ran.push("site orders"), 0) }));
vi.mock("@/lib/telegram/briefs", () => ({ runBriefJob: async () => (ran.push("site brief"), "sent") }));
vi.mock("@/lib/telegram/api", () => ({ telegramConfigured: () => true }));
vi.mock("@/lib/schwab/orders", () => ({ syncOrders: async () => void ran.push("follow up orders") }));
vi.mock("@/lib/schwab/brokerage", () => ({ getBrokerage: async () => void ran.push("renew Schwab") }));
vi.mock("@/lib/portfolio/maintenance", () => ({ rotateKeys: async () => ({}), sendBackup: async () => "sent" }));
vi.mock("@/lib/portfolio/secure-store", () => ({ keyFingerprintMatches: () => false, readEncrypted: async () => null, writeEncrypted: async () => {} }));
const { POST } = await import("@/app/api/jobs/[job]/route");
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const run = async (job: string, secret = "jobs-secret") =>
  (await POST(new Request("https://x.test", { method: "POST", headers: { authorization: `Bearer ${secret}` } }), { params: Promise.resolve({ job }) })).json().catch(() => null);

beforeEach(() => {
  ran.length = 0;
  rust.mockReset().mockImplementation(async (url) => (ran.push(`rust ${url.split("/").pop()}`), Response.json({ status: "ok", alerts: 1, extra: "private" })));
  vi.stubGlobal("fetch", rust);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("JOBS_SECRET", "jobs-secret");
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
  vi.stubEnv("RUST_JOBS", "");
});

it("the site does everything until a job is moved", async () => {
  for (const job of ["alerts", "bot", "orders", "asia"]) await run(job);
  expect(ran).toEqual(["site alerts", "site bot", "site orders", "site brief"]);
});

it("a moved job runs in Rust and not here, after the site has renewed the Schwab sign-in", async () => {
  vi.stubEnv("RUST_JOBS", "alerts, bot");
  expect(await run("alerts")).toEqual({ status: "ok", alerts: 1, by: "rust" });
  await run("bot");
  expect(ran).toEqual(["follow up orders", "renew Schwab", "rust alerts", "rust bot"]);
  expect(rust.mock.calls[0][1]).toMatchObject({ method: "POST", headers: { authorization: "Bearer made-up-secret-for-this-test" } });
});

it("the site steps in when Rust can't, so a warning isn't lost", async () => {
  vi.stubEnv("RUST_JOBS", "bot");
  for (const broken of [async () => Response.json({ status: "not-ready" }, { status: 503 }), async () => Promise.reject(new Error("down"))]) {
    ran.length = 0;
    rust.mockImplementation(broken);
    await run("bot");
    expect(ran).toEqual(["site bot"]);
  }
});

it("orders never move this way, and strangers start nothing", async () => {
  vi.stubEnv("RUST_JOBS", "orders,backup,rotate-key,alerts");
  await run("orders");
  expect(ran).toEqual(["site orders"]);
  ran.length = 0;
  await run("alerts", "wrong");
  expect(ran).toEqual([]);
});

it("briefs move together, and the site only writes one if Rust never started", async () => {
  vi.stubEnv("RUST_JOBS", "briefs");
  expect(await run("asia")).toMatchObject({ by: "rust" });
  await run("alerts");
  expect(ran).toEqual(["renew Schwab", "rust asia", "site alerts"]);

  ran.length = 0;
  rust.mockImplementation(async () => Response.json({ status: "not-ready" }, { status: 503 }));
  await run("weekly");
  expect(ran).toEqual(["renew Schwab", "site brief"]);

  // It may still be writing, or Telegram refused it. The worker asks again, and nobody pays twice.
  for (const broken of [async () => Promise.reject(new Error("timeout")), async () => Response.json({ status: "error" }, { status: 500 })]) {
    ran.length = 0;
    rust.mockImplementation(broken);
    expect(await run("us-close")).toEqual({ status: "error" });
    expect(ran).toEqual(["renew Schwab"]);
  }
});
