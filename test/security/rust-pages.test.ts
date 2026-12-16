import { beforeEach, expect, it, vi } from "vitest";

let owner = true;
const site = vi.fn(async () => ({ from: "site" }));
const renew = vi.fn(async () => "token");
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => ({ pf_ccy: { value: "AUD; secret=1" }, session: { value: "private" } })[n] }) }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: async () => owner }));
vi.mock("@/lib/schwab/oauth", () => ({ schwabConfigured: () => true, accessToken: renew, SchwabSignInNeeded: class extends Error {} }));
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

let respond: typeof import("@/lib/desk/respond").respond;
let pages: typeof import("@/lib/desk/rust-pages");
const open = async (path = "overview", origin = "https://x.test") =>
  respond(site, new Request(`${origin}/api/desk/${path}`, { headers: { cookie: "session=private", authorization: "Bearer theirs" } }));

beforeEach(async () => {
  vi.resetModules(); // forget that Rust was down
  ({ respond } = await import("@/lib/desk/respond"));
  pages = await import("@/lib/desk/rust-pages");
  owner = true;
  site.mockClear();
  renew.mockClear();
  rust.mockReset().mockImplementation(async () => Response.json({ from: "rust" }));
  vi.stubGlobal("fetch", rust);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
  vi.stubEnv("RUST_JOBS", "pages");
});

it("the site loads every page until pages are moved", async () => {
  vi.stubEnv("RUST_JOBS", "alerts,bot");
  expect(await (await open()).json()).toEqual({ from: "site" });
  await pages.refreshRust();
  expect(rust).not.toHaveBeenCalled();
});

it("Rust answers the owner, and is told the currency but no sign-in", async () => {
  const res = await open("crypto?range=1y");
  expect(await res.json()).toEqual({ from: "rust" });
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(site).not.toHaveBeenCalled();
  expect(renew).toHaveBeenCalledTimes(1);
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

it("stocks, orders, odd addresses and the check page stay on the site", async () => {
  for (const path of ["stocks", "orders?symbol=VOO", "would-alert", "act/watch", "overview/../refresh", "overviews"]) await open(path);
  await open("overview", pages.HERE);
  expect(rust).not.toHaveBeenCalled();
});

it("the stocks page moves by itself, and an order can never be sent through here", async () => {
  vi.stubEnv("RUST_JOBS", "stocks");
  expect(await (await open("stocks")).json()).toEqual({ from: "rust" });
  await open("orders?symbol=VOO");
  expect(rust.mock.calls.map((c) => c[0])).toEqual(["https://desk.test/api/desk/stocks", "https://desk.test/api/desk/orders?symbol=VOO"]);
  expect(renew).not.toHaveBeenCalled(); // Rust has the keys for that now
  expect(await (await open()).json()).toEqual({ from: "site" });
  await respond(site, new Request("https://x.test/api/desk/orders", { method: "POST" }));
  expect(rust).toHaveBeenCalledTimes(2);
});

it("one page that fails is loaded here, and a wrong question is passed on", async () => {
  rust.mockImplementationOnce(async () => Response.json({ error: "x" }, { status: 502 }));
  expect(await (await open()).json()).toEqual({ from: "site" });
  expect(await (await open()).json()).toEqual({ from: "rust" });
  rust.mockImplementationOnce(async () => Response.json({ error: "That isn't a valid request" }, { status: 400 }));
  expect((await open("asset")).status).toBe(400);
});

it("when Rust is down, only the first page waits for it", async () => {
  rust.mockImplementation(async () => Promise.reject(new Error("down")));
  expect(await (await open()).json()).toEqual({ from: "site" });
  expect(await (await open("radar")).json()).toEqual({ from: "site" });
  expect(rust).toHaveBeenCalledTimes(1);
});
