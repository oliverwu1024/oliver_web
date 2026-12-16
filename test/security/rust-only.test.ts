import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

/** With "only" in RUST_JOBS the site's own version must never do anything, as if it were already deleted. */
const site: string[] = [];
const own = (what: string) => async () => (site.push(what), null);
let session: unknown = { user: { githubId: "12345" } }; // signed in the site's own way
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => void jar.set(k, v), delete: (k: string) => void jar.delete(k) }) }));
vi.mock("next/server", async (real) => ({ ...(await real<object>()), connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/auth", () => ({ auth: (f?: unknown) => (typeof f === "function" ? (r: object) => f(Object.assign(r, { auth: session })) : Promise.resolve(session)), handlers: { GET: own("sign in"), POST: own("sign in") } }));
vi.mock("@/lib/alerts/run", () => ({ runAlerts: own("alerts"), wouldAlert: own("would alert") }));
vi.mock("@/lib/alerts/run-bot", () => ({ runBotAlerts: own("bot") }));
vi.mock("@/lib/schwab/scheduled", () => ({ runScheduled: own("orders") }));
vi.mock("@/lib/schwab/orders", () => ({ syncOrders: own("sync") }));
vi.mock("@/lib/schwab/brokerage", () => ({ getBrokerage: own("brokerage"), forgetPositions: own("forget") }));
vi.mock("@/lib/schwab/oauth", () => ({ accessToken: own("renew"), schwabConfigured: () => true, authorizeUrl: own("authorize"), exchangeCode: own("exchange"), disconnect: own("disconnect"), SchwabSignInNeeded: class extends Error {} }));
vi.mock("@/lib/telegram/briefs", () => ({ runBriefJob: own("brief") }));
vi.mock("@/lib/telegram/api", () => ({ SITE_URL: "https://x.test", telegramConfigured: () => false }));
vi.mock("@/lib/telegram/handler", () => ({ handleUpdate: own("telegram"), ownerText: (u: { text?: string }) => u.text ?? null }));
vi.mock("@/lib/portfolio/maintenance", () => ({ sendBackup: own("backup"), rotateKeys: own("rotate") }));
vi.mock("@/lib/portfolio/snapshots", () => ({ takeSnapshot: own("snapshot") }));
vi.mock("@/lib/portfolio/refresh", () => ({ acquireRefreshSlot: async () => null }));
vi.mock("@/lib/portfolio/secure-store", () => ({ keyFingerprintMatches: () => false, readEncrypted: async (k: string) => (k === "sessions" ? sessions : null), writeEncrypted: async () => {} }));
vi.mock("@/app/portfolio/journal/actions", () => ({ watch: own("watch"), unwatch: own("unwatch"), saveBuy: own("journal"), deleteBuy: own("journal") }));
vi.mock("@/app/portfolio/stocks/order-actions", () => ({ reviewBuy: own("review"), confirmBuy: own("confirm"), cancelOrder: own("cancel"), cancelScheduled: own("cancel"), lookupStock: own("lookup") }));
let sessions: unknown[] = [];

const { POST: job } = await import("@/app/api/jobs/[job]/route");
const { GET: cron } = await import("@/app/api/cron/snapshot/route");
const { POST: telegram } = await import("@/app/api/telegram/handle/route");
const { POST: act } = await import("@/app/api/desk/act/[name]/route");
const { POST: snapshot } = await import("@/app/api/desk/snapshot/route");
const { POST: orders } = await import("@/app/api/desk/orders/route");
const { POST: refresh } = await import("@/app/api/portfolio/refresh/route");
const { GET: connect } = await import("@/app/api/schwab/connect/route");
const { GET: check } = await import("@/app/api/desk/check/route");
const auth = await import("@/app/api/auth/[...nextauth]/route");
const { respond } = await import("@/lib/desk/respond");
const { isOwner } = await import("@/lib/portfolio/access");
const { proxy } = await import("@/proxy");

const X = "https://x.test";
const SESSION = "a".repeat(43);
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const post = (path: string, body: unknown = {}) => new Request(`${X}${path}`, { method: "POST", headers: { origin: X, authorization: "Bearer jobs" }, body: JSON.stringify(body) });
const owner = async () => {
  const { createHash } = await import("node:crypto");
  sessions = [{ id: createHash("sha256").update(SESSION).digest("hex"), github: "12345", until: Date.now() + 1e6 }];
  for (const k of ["desk", "__Host-desk"]) jar.set(k, SESSION);
};

beforeEach(() => {
  site.length = 0;
  sessions = [];
  jar.clear();
  session = { user: { githubId: "12345" } };
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", rust);
  for (const [k, v] of Object.entries({ RUST_JOBS: "bot, only", ALLOWED_GITHUB_ID: "12345", JOBS_SECRET: "jobs", CRON_SECRET: "jobs", DESK_SERVER_URL: "https://desk.test", DESK_SERVER_SECRET: "made-up-secret-for-this-test", PORTFOLIO_DEV_BYPASS: "" })) vi.stubEnv(k, v);
});

const DOWN: [string, () => Promise<Response>][] = [
  ["is down", async () => Promise.reject(new Error("down"))],
  ["isn't set up", async () => Response.json({ status: "not-ready" }, { status: 503 })],
  ["knows no such address", async () => new Response("Not Found", { status: 404 })],
  ["fails", async () => Response.json({ error: "x" }, { status: 500 })],
];

it.each(DOWN)("when Rust %s, nothing is done here and the problem shows", async (_, answer) => {
  rust.mockReset().mockImplementation(answer);
  await owner();
  for (const name of ["alerts", "bot", "orders", "backup", "asia"]) expect((await job(post("/"), { params: Promise.resolve({ job: name }) })).status, name).toBe(500);
  expect((await cron(post("/"))).status).toBe(500);
  expect((await telegram(post("/", { text: "/orders" }))).status).toBe(500);
  expect(await (await act(post("/api/desk/act/watch"), { params: Promise.resolve({ name: "watch" }) })).json()).toMatchObject({ ok: false });
  expect(await (await snapshot(post("/api/desk/snapshot"))).json()).toMatchObject({ ok: false });
  expect(await (await orders(post("/api/desk/orders", { do: "confirm", id: "1" }))).json()).toMatchObject({ ok: false });
  expect(await (await refresh(post("/api/portfolio/refresh"))).json()).toMatchObject({ ok: false });
  expect((await connect(new Request(`${X}/api/schwab/connect`))).headers.get("location")).toContain("connect=failed");
  for (const page of ["overview", "stocks", "orders?symbol=VOO"]) {
    const res = await respond(own(page), new Request(`${X}/api/desk/${page}`));
    expect([res.status, typeof (await res.json()).error], page).toEqual([502, "string"]);
  }
  for (const path of ["/api/auth/signin", "/api/auth/signin?own=1"]) expect((await auth.GET(new NextRequest(`${X}${path}`))).status).toBe(503);
  expect(site).toEqual([]);
});

it("only Rust's sign-in counts, and the site's own is gone", async () => {
  expect(await isOwner()).toBe(false);
  expect((await auth.POST(new NextRequest(`${X}/api/auth/signin/github`, { method: "POST" }))).status).toBe(404);
  expect((await auth.GET(new NextRequest(`${X}/api/auth/callback/github?code=c&state=s`))).status).toBe(404);
  await owner();
  session = null;
  expect(await isOwner()).toBe(true);
  expect(site).toEqual([]);
});

it("the old pages can't be opened or posted to", async () => {
  await owner();
  const visit = (path: string, method = "GET") =>
    (proxy as unknown as (r: NextRequest) => Promise<Response>)(new NextRequest(`${X}${path}`, { method, headers: { cookie: `desk=${SESSION}; __Host-desk=${SESSION}; pf_old_site=1` } }));
  expect((await visit("/portfolio?old=1")).headers.get("location")).toBe(`${X}/desk`);
  expect((await visit("/portfolio/cash")).headers.get("location")).toBe(`${X}/desk?page=cash`);
  expect((await visit("/portfolio/cash", "POST")).status).toBe(404);
  expect((await visit("/desk")).status).toBe(200);
});

it("there is nothing left to compare", async () => {
  await owner();
  expect((await check(new Request(`${X}/api/desk/check`))).status).toBe(502);
  expect(site).toEqual([]);
});
