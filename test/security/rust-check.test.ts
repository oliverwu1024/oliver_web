import { beforeEach, expect, it, vi } from "vitest";

const isOwner = vi.fn(async () => true);
const docs = new Map<string, unknown>();
vi.mock("@/lib/portfolio/secure-store", () => ({ readEncrypted: async (n: string) => docs.get(n) ?? null, writeEncrypted: async (n: string, v: unknown) => void docs.set(n, v) }));
vi.mock("next/server", async (real) => ({ ...(await real<object>()), connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidateTag: () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "AUD" }) }) }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
for (const name of ["alerts", "asset", "bot", "briefs", "cash", "crypto", "ideas", "journal", "markets", "news", "overview", "radar", "would-alert"]) {
  vi.doMock(`@/app/api/desk/${name}/route`, () => ({ GET: async () => Response.json({ net: 123456.78, name: "My Secret Bank", prices: { "crypto:BTC": 1 }, stories: [], same: 1 }) }));
}
const { GET } = await import("@/app/api/desk/check/route");
const start = new Request("https://x.test/api/desk/check");
const compare = new Request("https://x.test/api/desk/check?compare=1");
const asked = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  isOwner.mockReset().mockResolvedValue(true);
  asked.mockReset().mockImplementation(async () => Response.json({ net: 111111.11, name: "Other Bank", prices: {}, stories: [], same: 1 }));
  vi.stubGlobal("fetch", asked);
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test/");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
});

it("says where answers differ without ever showing an amount, a name or the secret", async () => {
  const text = await (await GET(compare)).text();
  expect(JSON.parse(text).summary).toBe("1 of 15 match");
  expect(text).toContain("net: 10.0% apart");
  expect(text).toContain("prices: number here, missing in Rust");
  expect(text).not.toMatch(/123456|111111|Bank|BTC"?:|made-up-secret/);
  expect(asked.mock.calls[0][1].headers).toMatchObject({ authorization: "Bearer made-up-secret-for-this-test" });
});

it("strangers can't use it, and the secret is only sent over https", async () => {
  isOwner.mockResolvedValue(false);
  expect((await GET(start)).status).toBe(404);
  isOwner.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const url of ["http://desk.test", "https://user@desk.test", "https://desk.test/path", ""]) {
    vi.stubEnv("DESK_SERVER_URL", url);
    expect((await GET(start)).status).toBe(502);
  }
  expect(asked).not.toHaveBeenCalled();
});

it("passes on wallet and price settings only, and no other key", async () => {
  const { shareSettings, SHARED } = await import("@/lib/desk/server-settings");
  for (const n of SHARED) vi.stubEnv(n, "");
  vi.stubEnv("ALLOWED_TELEGRAM_USER_ID", "");
  for (const n of ["SCHWAB_CLIENT_SECRET", "TELEGRAM_BOT_TOKEN", "ANTHROPIC_API_KEY", "AUTH_SECRET", "AUTH_GITHUB_SECRET", "DATA_ENCRYPTION_KEY", "JOBS_SECRET"]) vi.stubEnv(n, "private");
  vi.stubEnv("EVM_WALLETS", " Main:0xabc ");
  await shareSettings();
  expect(docs.get("server-settings")).toEqual({ EVM_WALLETS: "Main:0xabc" });
  // These two are public: they are in the addresses of GitHub's and Schwab's own sign-in pages.
  expect(SHARED.filter((n) => n !== "AUTH_GITHUB_ID" && n !== "SCHWAB_CALLBACK_URL").join()).not.toMatch(/SECRET|SCHWAB|TOKEN|ANTHROPIC|AUTH|ENCRYPTION|JOBS|DESK/);
});

it("one stuck question doesn't hold up the others", async () => {
  vi.useFakeTimers();
  asked.mockImplementation((url) => (url.includes("/cash") ? new Promise(() => {}) : Promise.resolve(Response.json({}))));
  const page = GET(compare);
  await vi.advanceTimersByTimeAsync(60_000);
  const { answers } = (await (await page).json()) as { answers: { question: string; result: string }[] };
  vi.useRealTimers();
  expect(answers).toHaveLength(15);
  expect(answers.filter((a) => a.result === "Rust didn't answer").map((a) => a.question)).toEqual(["cash"]);
});

it("clears remembered prices first, then compares in a second request", async () => {
  const res = await GET(start);
  expect([res.status, res.headers.get("location")]).toEqual([307, "/api/desk/check?compare=1"]);
  expect(asked.mock.calls.map(([url, init]) => [url, init.method])).toEqual([["https://desk.test/api/desk/refresh", "POST"]]);
  asked.mockClear();
  await GET(compare);
  expect(asked.mock.calls.every(([, init]) => init.method === undefined)).toBe(true);
});
