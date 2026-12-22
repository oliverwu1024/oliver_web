import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
const isOwner = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
}));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/desk/server-settings", () => ({ shareSettings: async () => {} }));

const connect = await import("@/app/api/schwab/connect/route");
const callback = await import("@/app/api/schwab/callback/route");
const { disconnectSchwab, finishSignIn } = await import("@/lib/desk/schwab-sign-in");

/** What reached the Rust server, which does the Schwab sign-in. */
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const sent = () => rust.mock.calls.map(([url, init]) => [new URL(url).pathname, JSON.parse(String(init.body))]);
const start = () => connect.GET();
const back = (q: string) => callback.GET(new Request(`https://oliverwu1024.dev/api/schwab/callback?${q}`));
const paste = (url: string) => {
  const fd = new FormData();
  fd.set("url", url);
  return finishSignIn({ ok: false }, fd);
};

beforeEach(() => {
  jar.clear();
  isOwner.mockReset().mockResolvedValue(true);
  vi.stubEnv("SCHWAB_CALLBACK_URL", "");
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  rust.mockReset().mockImplementation(async (url) => Response.json(url.endsWith("/start") ? { url: "https://api.schwabapi.com/v1/oauth/authorize?x=1" } : { ok: true }));
  vi.stubGlobal("fetch", rust);
});

describe("Schwab sign-in", () => {
  it("is invisible to everyone but the owner", async () => {
    isOwner.mockResolvedValue(false);
    jar.set("pf_schwab_state", "s");
    expect((await start()).status).toBe(404);
    expect((await back("code=c&state=s")).status).toBe(404);
    expect((await finishSignIn({ ok: false }, new FormData())).message).toBe("Not found.");
    await disconnectSchwab();
    expect(rust).not.toHaveBeenCalled();
  });

  it("sends the owner to the address Rust gives, tied to this browser", async () => {
    const res = await start();
    expect(res.headers.get("location")).toBe("https://api.schwabapi.com/v1/oauth/authorize?x=1");
    expect(sent()).toEqual([["/api/schwab/start", { state: jar.get("pf_schwab_state") }]]);
    rust.mockImplementation(async () => Promise.reject(new Error("down")));
    expect((await start()).headers.get("location")).toBe("/desk?page=orders&connect=failed");
  });

  it("passes on a code only for the login this browser started, once", async () => {
    jar.set("pf_schwab_state", "good");
    expect((await back("code=c&state=evil")).headers.get("location")).toBe("/desk?page=orders&connect=failed");
    expect((await back("code=c&state=good")).headers.get("location")).toBe("/desk?page=orders&connect=failed"); // state already used up
    expect(rust).not.toHaveBeenCalled();
    jar.set("pf_schwab_state", "good");
    expect((await back("code=c%40&state=good")).headers.get("location")).toBe("/desk?page=orders");
    expect(sent()).toEqual([["/api/schwab/finish", { code: "c@" }]]);
    jar.set("pf_schwab_state", "good");
    rust.mockImplementation(async () => Response.json({ ok: false }));
    expect((await back("code=c&state=good")).headers.get("location")).toBe("/desk?page=orders&connect=failed");
  });

  it("accepts a pasted 127.0.0.1 address from this login only", async () => {
    vi.stubEnv("SCHWAB_CALLBACK_URL", "https://127.0.0.1");
    jar.set("pf_schwab_state", "good");
    expect((await paste("nonsense")).ok).toBe(false);
    expect((await paste("https://evil.com/?code=c&state=good")).ok).toBe(false);
    expect((await paste("https://127.0.0.1/?code=c&state=bad")).ok).toBe(false);
    expect(rust).not.toHaveBeenCalled();
    expect((await paste("https://127.0.0.1/?code=c&session=x&state=good")).ok).toBe(true);
    expect(sent()).toEqual([["/api/schwab/finish", { code: "c" }]]);
  });

  it("disconnects through Rust", async () => {
    await disconnectSchwab();
    expect(sent()).toEqual([["/api/schwab/disconnect", {}]]);
  });
});
