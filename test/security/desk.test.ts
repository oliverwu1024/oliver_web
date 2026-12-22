import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const isOwner = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/desk/server-settings", () => ({ shareSettings: async () => {} }));

/** What reached the Rust server. */
const sent: { path: string; body: unknown }[] = [];
const { POST: act } = await import("@/app/api/desk/act/[name]/route");
const { fromRust } = await import("@/lib/desk/respond");
const { toForm } = await import("@/lib/desk/form");

const call = (name: string, body: unknown, origin: string | null = "https://x.test") =>
  act(new Request(`https://x.test/api/desk/act/${name}`, { method: "POST", headers: origin ? { origin } : {}, body: JSON.stringify(body) }), { params: Promise.resolve({ name }) });

beforeEach(() => {
  sent.length = 0;
  isOwner.mockReset().mockResolvedValue(true);
  vi.stubEnv("DESK_SERVER_URL", "https://rust.test");
  vi.stubEnv("DESK_SERVER_SECRET", "s");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    sent.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
    return Response.json(path.startsWith("/api/desk/act/") ? { ok: true, message: "Saved." } : { page: path });
  });
});

describe("the desk's addresses", () => {
  it("every one answers through the owner check", () => {
    const routes = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routes(join(dir, e.name)) : [join(dir, e.name)]));
    const files = routes("app/api/desk");
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const [, method, rest] of src.matchAll(/export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE)\b([\s\S]{0,160})/g)) {
        expect(rest, `${f} ${method}`).toMatch(method === "GET" ? /^ = fromRust;/ : /respondToPost\(req,/);
      }
    }
  });

  it("strangers get a bare 404, and Rust never hears of it", async () => {
    isOwner.mockResolvedValue(false);
    const r = await fromRust(new Request("https://x.test/api/desk/overview"));
    expect([r.status, await r.text()]).toEqual([404, "Not Found"]);
    expect((await call("watch", { market: "stock", symbol: "VOO" })).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("changes are only accepted from this site", async () => {
    for (const origin of [null, "null", "https://evil.test", "http://x.test"]) expect((await call("watch", { market: "stock", symbol: "VOO" }, origin)).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("passes the owner's change to Rust as it came", async () => {
    expect(await (await call("watch", { market: "stock", symbol: "voo" })).json()).toEqual({ ok: true, message: "Saved." });
    expect(sent).toEqual([{ path: "/api/desk/act/watch", body: { market: "stock", symbol: "voo" } }]);
  });

  it("knows nothing but its own list", async () => {
    for (const name of ["constructor", "__proto__", "toString", "buy", "orders"]) expect((await call(name, {})).status).toBe(400);
    expect(sent).toEqual([]);
  });

  it("only asks Rust for the pages it has", async () => {
    expect(await (await fromRust(new Request("https://x.test/api/desk/overview?x=1"))).json()).toEqual({ page: "/api/desk/overview" });
    expect((await fromRust(new Request("https://x.test/api/desk/act/watch"))).status).toBe(404);
    expect(sent.map((s) => s.path)).toEqual(["/api/desk/overview"]);
  });

  it("is never kept in a shared cache", async () => {
    expect((await fromRust(new Request("https://x.test/api/desk/overview"))).headers.get("cache-control")).toBe("private, no-store");
  });
});

it("form fields from JSON are plain text with limits", () => {
  const f = toForm({ a: "x".repeat(9000), n: 5, list: ["1", "2"], o: { x: 1 }, t: true });
  expect(String(f.get("a"))).toHaveLength(5000);
  expect([f.get("n"), f.getAll("list"), f.get("o"), f.get("t")]).toEqual(["5", ["1", "2"], null, null]);
  for (const bad of [null, [], "x", 3]) expect([...toForm(bad).keys()]).toEqual([]);
});
