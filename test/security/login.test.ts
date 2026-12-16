import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const docs = new Map<string, unknown>();
const jar = new Map<string, string>();
let storageDown = false;
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => {
    if (storageDown) throw new Error("down");
    return structuredClone(docs.get(k) ?? null);
  },
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => void jar.set(k, v) }) }));
vi.mock("@/auth", () => ({ auth: async () => null }));
vi.stubEnv("NODE_ENV", "production");
const { endSession, sessionIsOwners, SESSION_COOKIE, signInWithRust } = await import("@/lib/desk/session");
const { isOwner } = await import("@/lib/portfolio/access");

const SITE = "https://oliverwu1024.dev";
const GOOD = "a".repeat(43);
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const save = (o: object = {}) =>
  docs.set("sessions", [{ id: createHash("sha256").update(GOOD).digest("hex"), github: "12345", until: Date.now() + 60_000, ...o }]);
const visit = (path: string, started?: string, site = SITE) =>
  signInWithRust(new NextRequest(`${site}${path}`, { headers: started ? { cookie: `__Host-desk-login=${started}` } : {} }));
const cookiesOf = (res: Response | null) => res!.headers.getSetCookie();

beforeEach(() => {
  docs.clear();
  jar.clear();
  storageDown = false;
  save();
  rust.mockReset();
  vi.stubGlobal("fetch", rust);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("RUST_JOBS", "login");
  vi.stubEnv("ALLOWED_GITHUB_ID", "12345");
  vi.stubEnv("PORTFOLIO_DEV_BYPASS", "");
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
});

describe("a session", () => {
  it("opens the portfolio for the owner", async () => {
    expect(await isOwner()).toBe(false);
    jar.set(SESSION_COOKIE, GOOD);
    expect(await isOwner()).toBe(true);
  });

  it("is refused when made up, run out, someone else's, or switched off", async () => {
    for (const bad of [undefined, "", "b".repeat(43), `${GOOD}a`, createHash("sha256").update(GOOD).digest("hex")]) expect(await sessionIsOwners(bad)).toBe(false);
    save({ until: Date.now() - 1 });
    expect(await sessionIsOwners(GOOD)).toBe(false);
    save({ github: "99" });
    expect(await sessionIsOwners(GOOD)).toBe(false);
    save();
    expect(await sessionIsOwners(GOOD)).toBe(true);
    for (const [k, v] of [["ALLOWED_GITHUB_ID", ""], ["ALLOWED_GITHUB_ID", "99"], ["RUST_JOBS", "pages"]]) {
      vi.stubEnv(k, v);
      expect(await sessionIsOwners(GOOD), k).toBe(false);
      vi.stubEnv("ALLOWED_GITHUB_ID", "12345");
      vi.stubEnv("RUST_JOBS", "login");
    }
    storageDown = true;
    expect(await sessionIsOwners(GOOD)).toBe(false);
  });

  it("ends for good on signing out, even if Rust is down", async () => {
    jar.set(SESSION_COOKIE, GOOD);
    rust.mockRejectedValue(new Error("down"));
    await endSession();
    expect(jar.get(SESSION_COOKIE)).toBe("");
    expect(await sessionIsOwners(GOOD)).toBe(false); // a copy of the cookie is worthless
  });
});

describe("signing in", () => {
  it("goes to GitHub and back, with cookies that scripts and other sites can't read", async () => {
    rust.mockResolvedValueOnce(Response.json({ url: "https://github.com/login/oauth/authorize?x=1", started: "box" }));
    const there = await visit("/api/auth/signin?callbackUrl=/desk");
    expect(there!.headers.get("location")).toBe("https://github.com/login/oauth/authorize?x=1");
    expect(cookiesOf(there)[0]).toMatch(/^__Host-desk-login=box;.*Secure; HttpOnly; SameSite=lax/i);

    rust.mockResolvedValueOnce(Response.json({ session: GOOD, seconds: 43200 }));
    const back = await visit("/api/auth/callback/github?code=c&state=s", "box");
    expect(JSON.parse(String(rust.mock.calls[1][1].body))).toEqual({ code: "c", state: "s", started: "box" });
    expect(back!.headers.get("location")).toBe(`${SITE}/desk`);
    expect(cookiesOf(back)[0]).toMatch(new RegExp(`^__Host-desk=${GOOD};.*Max-Age=43200;.*Secure; HttpOnly; SameSite=lax`, "i"));
    expect(cookiesOf(back)[1]).toMatch(/^__Host-desk-login=;.*Max-Age=0/);
  });

  it("sends anyone else to the home page without a session", async () => {
    rust.mockResolvedValueOnce(Response.json({ refused: "another account" }));
    for (const path of ["?code=c&state=s", "?error=access_denied"]) {
      const res = await visit(`/api/auth/callback/github${path}`, "box");
      expect(res!.headers.get("location")).toBe(`${SITE}/`);
      expect(cookiesOf(res).join()).not.toMatch(/__Host-desk=/);
    }
  });

  it("is left to the site's own sign-in when Rust can't, so the owner is never locked out", async () => {
    rust.mockRejectedValueOnce(new Error("down"));
    expect(await visit("/api/auth/signin")).toBeNull();
    rust.mockResolvedValueOnce(Response.json({ status: "not-ready" }, { status: 503 }));
    expect(await visit("/api/auth/signin")).toBeNull();
    rust.mockResolvedValueOnce(Response.json({ status: "error" }, { status: 500 })); // like a mistyped GitHub secret
    const res = await visit("/api/auth/callback/github?code=c&state=s", "box");
    expect(res!.headers.get("location")).toBe(`${SITE}/api/auth/signin?own=1&callbackUrl=/desk`);
    rust.mockClear();
    expect(await visit("/api/auth/signin?own=1&callbackUrl=/desk")).toBeNull();
    expect(await visit("/api/auth/callback/github?code=c&state=s")).toBeNull(); // the site started this one
    expect(await visit("/api/auth/session")).toBeNull();
    expect(await visit("/api/auth/signin", undefined, "https://preview.vercel.app")).toBeNull();
    vi.stubEnv("RUST_JOBS", "");
    expect(await visit("/api/auth/signin")).toBeNull();
    expect(rust).not.toHaveBeenCalled();
  });
});
