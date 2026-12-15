import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const isOwner = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/auth", () => ({ auth: async () => null, signOut: async () => {} }));
const docs = new Map<string, unknown>();
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => structuredClone(docs.get(k) ?? null),
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));

const { POST: act } = await import("@/app/api/desk/act/[name]/route");
const { respond } = await import("@/lib/desk/respond");
const { toForm } = await import("@/lib/desk/form");

const call = (name: string, body: unknown, origin: string | null = "https://x.test") =>
  act(new Request(`https://x.test/api/desk/act/${name}`, { method: "POST", headers: origin ? { origin } : {}, body: JSON.stringify(body) }), { params: Promise.resolve({ name }) });

beforeEach(() => {
  docs.clear();
  isOwner.mockReset().mockResolvedValue(true);
});

describe("the desk's addresses", () => {
  it("every one answers through the owner check", () => {
    const routes = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routes(join(dir, e.name)) : [join(dir, e.name)]));
    const files = routes("app/api/desk");
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const [, method, rest] of src.matchAll(/export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE)\b([\s\S]{0,160})/g)) {
        expect(rest, `${f} ${method}`).toMatch(method === "GET" ? /respond\(/ : /respondToPost\(req,/);
      }
    }
  });

  it("strangers get a bare 404, and the data is never even loaded", async () => {
    isOwner.mockResolvedValue(false);
    const load = vi.fn();
    const r = await respond(load);
    expect([r.status, await r.text()]).toEqual([404, "Not Found"]);
    expect(load).not.toHaveBeenCalled();
    expect((await call("watch", { market: "stock", symbol: "VOO" })).status).toBe(404);
    expect(docs.size).toBe(0);
  });

  it("changes are only accepted from this site", async () => {
    for (const origin of [null, "null", "https://evil.test", "http://x.test"]) expect((await call("watch", { market: "stock", symbol: "VOO" }, origin)).status).toBe(404);
    expect(docs.size).toBe(0);
  });

  it("saves through the same checks as the current site", async () => {
    expect(await (await call("watch", { market: "stock", symbol: "voo" })).json()).toMatchObject({ ok: true });
    expect(await (await call("watch", { market: "bonds", symbol: "VOO" })).json()).toMatchObject({ ok: false });
    expect(JSON.stringify(docs.get("watchlist"))).toContain("VOO");
  });

  it("knows nothing but its own list", async () => {
    for (const name of ["constructor", "__proto__", "toString", "buy", "orders"]) expect((await call(name, {})).status).toBe(400);
  });

  it("adds, changes and deletes a cash account, and refuses nonsense", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const account = { bank: "Bank", type: "Savings", currency: "AUD", amount: "1,200.50" };
    expect(await (await call("cash-add", account)).json()).toMatchObject({ ok: true });
    expect(await (await call("cash-add", { ...account, amount: "lots" })).json()).toMatchObject({ ok: false });
    expect(await (await call("cash-delete", { id: "nope" })).json()).toMatchObject({ ok: false });
    vi.unstubAllEnvs();
  });

  it("every action on the list turns a stranger away", async () => {
    isOwner.mockResolvedValue(false);
    const src = readFileSync("app/api/desk/act/[name]/route.ts", "utf8");
    const names = [...src.slice(src.indexOf("const ACTIONS")).matchAll(/^ {2}"?([a-z-]+)"?: \(/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(14);
    for (const name of names) expect((await call(name, { id: "x" })).status, name).toBe(404);
    expect(docs.size).toBe(0);
  });

  it("is never kept in a shared cache", async () => {
    expect((await respond(async () => ({}))).headers.get("cache-control")).toBe("private, no-store");
  });
});

it("form fields from JSON are plain text with limits", () => {
  const f = toForm({ a: "x".repeat(9000), n: 5, list: ["1", "2"], o: { x: 1 }, t: true });
  expect(String(f.get("a"))).toHaveLength(5000);
  expect([f.get("n"), f.getAll("list"), f.get("o"), f.get("t")]).toEqual(["5", ["1", "2"], null, null]);
  for (const bad of [null, [], "x", 3]) expect([...toForm(bad).keys()]).toEqual([]);
});
