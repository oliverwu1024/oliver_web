import { beforeEach, expect, it, vi } from "vitest";

const isOwner = vi.fn(async () => true);
vi.mock("next/server", async (real) => ({ ...(await real<object>()), connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidateTag: () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "AUD" }) }) }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
for (const name of ["alerts", "asset", "bot", "briefs", "cash", "crypto", "ideas", "journal", "markets", "news", "overview", "radar"]) {
  vi.doMock(`@/app/api/desk/${name}/route`, () => ({ GET: async () => Response.json({ net: 123456.78, name: "My Secret Bank", prices: { "crypto:BTC": 1 }, stories: [], same: 1 }) }));
}
const { GET } = await import("@/app/api/desk/check/route");
const asked = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  isOwner.mockReset().mockResolvedValue(true);
  asked.mockReset().mockImplementation(async () => Response.json({ net: 111111.11, name: "Other Bank", prices: {}, stories: [], same: 1 }));
  vi.stubGlobal("fetch", asked);
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test/");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
});

it("says where answers differ without ever showing an amount, a name or the secret", async () => {
  const text = await (await GET()).text();
  expect(JSON.parse(text).summary).toBe("1 of 13 match");
  expect(text).toContain("net: 10.0% apart");
  expect(text).toContain("prices: number here, missing in Rust");
  expect(text).not.toMatch(/123456|111111|Bank|BTC"?:|made-up-secret/);
  expect(asked.mock.calls.filter(([, init]) => init.method).map(([url]) => url)).toEqual(["https://desk.test/api/desk/refresh"]);
  expect(asked.mock.calls[0][1].headers).toMatchObject({ authorization: "Bearer made-up-secret-for-this-test" });
});

it("strangers can't use it, and the secret is only sent over https", async () => {
  isOwner.mockResolvedValue(false);
  expect((await GET()).status).toBe(404);
  isOwner.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const url of ["http://desk.test", "https://user@desk.test", "https://desk.test/path", ""]) {
    vi.stubEnv("DESK_SERVER_URL", url);
    expect((await GET()).status).toBe(502);
  }
  expect(asked).not.toHaveBeenCalled();
});
