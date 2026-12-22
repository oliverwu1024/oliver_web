import { beforeEach, expect, it, vi } from "vitest";

let owner = true;
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => ({ pf_ccy: { value: "AUD; secret=1" }, session: { value: "private" } })[n] }) }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: async () => owner }));
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

const { fromRust } = await import("@/lib/desk/respond");
const { refreshRust } = await import("@/lib/desk/rust-pages");
const open = async (path = "overview", method = "GET") =>
  fromRust(new Request(`https://x.test/api/desk/${path}`, { method, headers: { cookie: "session=private", authorization: "Bearer theirs" } }));

beforeEach(() => {
  owner = true;
  rust.mockReset().mockImplementation(async () => Response.json({ from: "rust" }));
  vi.stubGlobal("fetch", rust);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
});

it("Rust answers the owner, and is told the currency but no sign-in", async () => {
  const res = await open("crypto?range=1y");
  expect(await res.json()).toEqual({ from: "rust" });
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const [url, init] = rust.mock.calls[0];
  expect(url).toBe("https://desk.test/api/desk/crypto?range=1y");
  expect(init.method).toBeUndefined();
  expect(init.headers).toEqual({ authorization: "Bearer made-up-secret-for-this-test", cookie: "pf_ccy=AUDsecret" });
});

it("strangers get a 404 before Rust hears about it", async () => {
  owner = false;
  expect((await open()).status).toBe(404);
  expect(rust).not.toHaveBeenCalled();
});

it("only the pages are asked for, never an order or an odd address", async () => {
  for (const path of ["stocks", "orders?symbol=VOO"]) await open(path);
  expect(rust.mock.calls.map((c) => c[0])).toEqual(["https://desk.test/api/desk/stocks", "https://desk.test/api/desk/orders?symbol=VOO"]);
  rust.mockClear();
  for (const path of ["would-alert", "check", "act/watch", "overview/../refresh", "overviews"]) expect((await open(path)).status, path).toBe(404);
  expect((await open("orders", "POST")).status).toBe(404);
  expect(rust).not.toHaveBeenCalled();
});

it("a page that fails says so in Rust's words, and a wrong question is passed on", async () => {
  rust.mockImplementationOnce(async () => Response.json({ error: "No price for XYZ" }, { status: 500 }));
  const failed = await open("asset?symbol=XYZ");
  expect([failed.status, await failed.json()]).toEqual([502, { error: "No price for XYZ" }]);
  rust.mockImplementationOnce(async () => Response.json({ error: "That isn't a valid request" }, { status: 400 }));
  expect((await open("asset")).status).toBe(400);
});

it("when Rust is down, the page says so", async () => {
  rust.mockImplementation(async () => Promise.reject(new Error("down")));
  const res = await open();
  expect([res.status, await res.json()]).toEqual([502, { error: "The server isn't answering" }]);
  expect(await refreshRust()).toBe(false);
});
