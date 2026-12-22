import { beforeEach, expect, it, vi } from "vitest";

const ran: string[] = [];
let owner = true;
vi.mock("next/server", async (real) => ({ ...(await real<object>()), connection: async () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: async () => owner }));
vi.mock("@/lib/desk/schwab-sign-in", () => ({ disconnectSchwab: async () => void ran.push("site disconnect"), finishSignIn: async () => ({ ok: true }) }));
vi.mock("@/lib/desk/server-settings", () => ({ shareSettings: async () => void ran.push("share settings") }));
vi.mock("@/lib/portfolio/maintenance", () => ({ rotateKeys: async () => (ran.push("site rotate"), { status: "done" }) }));
vi.mock("@/lib/portfolio/secure-store", () => ({ keyFingerprintMatches: () => false }));
const { POST } = await import("@/app/api/jobs/[job]/route");
const telegram = (await import("@/app/api/telegram/handle/route")).POST;
const act = (await import("@/app/api/desk/act/[name]/route")).POST;
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const run = async (job: string, secret = "jobs-secret") => {
  const res = await POST(new Request("https://x.test", { method: "POST", headers: { authorization: `Bearer ${secret}` } }), { params: Promise.resolve({ job }) });
  return res.status === 404 ? 404 : res.json();
};

beforeEach(() => {
  owner = true;
  ran.length = 0;
  rust.mockReset().mockImplementation(async (url) => (ran.push(`rust ${url.split("/").pop()}`), Response.json({ status: "ok", alerts: 1, extra: "private" })));
  vi.stubGlobal("fetch", rust);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("JOBS_SECRET", "jobs-secret");
  vi.stubEnv("ALLOWED_TELEGRAM_USER_ID", "42");
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
});

it("every job runs in Rust, and says only how it went", async () => {
  expect(await run("alerts")).toEqual({ status: "ok", alerts: 1, by: "rust" });
  for (const job of ["bot", "orders", "snapshot", "backup", "asia", "weekly"]) await run(job);
  expect(ran).toEqual(["share settings", "rust alerts", "rust bot", "share settings", "rust orders", "share settings", "rust snapshot", "share settings", "rust backup", "share settings", "rust asia", "share settings", "rust weekly"]);
  expect(rust.mock.calls[0][1]).toMatchObject({ method: "POST", headers: { authorization: "Bearer made-up-secret-for-this-test" } });
});

it("the key jobs stay here, and strangers or unknown jobs start nothing", async () => {
  expect(await run("rotate-key")).toEqual({ status: "done" });
  expect(await run("key-check")).toEqual({ status: "different" });
  expect(ran).toEqual(["site rotate"]);
  ran.length = 0;
  for (const job of ["alerts", "rotate-key"]) expect(await run(job, "wrong")).toBe(404);
  for (const job of ["constructor", "changes", "nothing"]) expect(await run(job)).toBe(404);
  expect(ran).toEqual([]);
});

it("a job Rust didn't finish is reported, and the worker asks again later", async () => {
  // A brief may still be being written, so nothing here writes another one.
  for (const broken of [async () => Promise.reject(new Error("timeout")), async () => Response.json({ status: "error" }, { status: 500 }), async () => Response.json({ status: "not-ready" }, { status: 503 })]) {
    rust.mockImplementation(broken);
    expect(await run("us-close")).toEqual({ status: "error" });
  }
});

const message = (body: object, secret = "jobs-secret") =>
  telegram(new Request("https://x.test", { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body) }));
const fromOwner = (text: string) => ({ message: { text, from: { id: 42 }, chat: { id: 42, type: "private" } } });

it("Telegram messages from the owner are answered by Rust, once", async () => {
  await message(fromOwner("/orders"));
  expect(ran).toEqual(["rust handle"]);
  ran.length = 0;
  expect(await (await message({ message: { text: "hi", from: { id: 7 }, chat: { id: 7, type: "private" } } })).json()).toEqual({ status: "ignored" });
  expect(await (await message({ callback_query: {} })).json()).toEqual({ status: "ignored" });
  expect((await message(fromOwner("hi"), "wrong")).status).toBe(404);
  rust.mockImplementation(async () => Promise.reject(new Error("timeout")));
  expect((await message(fromOwner("/bought 1 BTC 2"))).status).toBe(500); // it may have been logged, so not again
  expect(ran).toEqual([]);
});

const change = (name: string, origin = "https://x.test") =>
  act(new Request("https://x.test/a", { method: "POST", headers: { origin }, body: JSON.stringify({ symbol: "BTC" }) }), { params: Promise.resolve({ name }) });

it("a change on a page is made once, by Rust, for the owner, from this site", async () => {
  rust.mockImplementation(async (url) => (ran.push(`rust ${url.split("/").pop()}`), Response.json({ ok: true, message: "Logged BTC." })));
  expect(await (await change("journal")).json()).toEqual({ ok: true, message: "Logged BTC." });
  expect(JSON.parse(String(rust.mock.calls[0][1].body))).toEqual({ symbol: "BTC" });
  await change("arrange");
  await change("schwab-disconnect"); // the Schwab sign-in stays here, and asks Rust itself
  expect(ran).toEqual(["rust journal", "rust arrange", "site disconnect"]);

  ran.length = 0;
  rust.mockImplementation(async () => Promise.reject(new Error("timeout")));
  expect(await (await change("journal")).json()).toMatchObject({ ok: false, message: expect.stringContaining("Check whether it was saved") });
  expect((await change("journal", "https://elsewhere.test")).status).toBe(404);
  owner = false;
  expect((await change("journal")).status).toBe(404);
  expect(ran).toEqual([]);
  expect(rust).toHaveBeenCalledTimes(3);
});
