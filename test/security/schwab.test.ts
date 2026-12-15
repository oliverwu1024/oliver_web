import { beforeEach, describe, expect, it, vi } from "vitest";

const docs = new Map<string, unknown>();
const jar = new Map<string, string>();
const isOwner = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
}));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (k: string) => structuredClone(docs.get(k) ?? null),
  writeEncrypted: async (k: string, v: unknown) => void docs.set(k, structuredClone(v)),
}));

const connect = await import("@/app/api/schwab/connect/route");
const callback = await import("@/app/api/schwab/callback/route");
const { disconnectSchwab, finishSignIn, previewBuy } = await import("@/app/portfolio/stocks/actions");
const { schwabGet, SchwabSignInNeeded } = await import("@/lib/schwab/oauth");
const { getBrokerage } = await import("@/lib/schwab/brokerage");

const calls: { url: string; body: string; auth: string }[] = [];
let tokenStatus = 200;
let apiStatus: number[] = [];
const accounts = [{ securitiesAccount: { positions: [], currentBalances: { liquidationValue: 100 } } }];
const DAY = 86_400_000;
const tokens = (o: object = {}) => ({ access: "acc-old", accessExpires: Date.now() + 20 * 60_000, refresh: "ref", connectedAt: Date.now(), ...o });
const back = (q: string) => callback.GET(new Request(`https://oliverwu1024.dev/api/schwab/callback?${q}`));

beforeEach(() => {
  docs.clear();
  jar.clear();
  calls.length = 0;
  tokenStatus = 200;
  apiStatus = [];
  isOwner.mockReset().mockResolvedValue(true);
  vi.stubEnv("SCHWAB_CLIENT_ID", "app-id");
  vi.stubEnv("SCHWAB_CLIENT_SECRET", "app-secret");
  vi.stubEnv("SCHWAB_CALLBACK_URL", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, init: { body?: URLSearchParams; headers: Record<string, string> }) => {
    calls.push({ url: String(url), body: String(init.body ?? ""), auth: init.headers.authorization });
    if (String(url).endsWith("/oauth/token")) {
      return Response.json({ access_token: "acc-new", refresh_token: "ref-new", expires_in: 1800 }, { status: tokenStatus });
    }
    if (String(url).endsWith("/accountNumbers")) return Response.json([{ accountNumber: "12345678", hashValue: "A".repeat(64) }]);
    if (String(url).includes("/quotes")) return Response.json({ VOO: { quote: { askPrice: 50 } } });
    if (String(url).endsWith("/previewOrder")) return Response.json({ orderValidationResult: { rejects: [] }, accountNumber: "12345678" });
    return Response.json(accounts, { status: apiStatus.shift() ?? 200 });
  });
});

describe("sign-in", () => {
  it("is invisible to everyone but the owner", async () => {
    isOwner.mockResolvedValue(false);
    jar.set("pf_schwab_state", "s");
    expect((await connect.GET()).status).toBe(404);
    expect((await back("code=c&state=s")).status).toBe(404);
    expect((await finishSignIn({ ok: false }, new FormData())).message).toBe("Not found.");
    docs.set("schwab-tokens", tokens());
    await disconnectSchwab();
    expect(docs.get("schwab-tokens")).not.toBeNull();
    expect(calls).toEqual([]);
  });

  it("sends the owner to Schwab with the registered callback and no secret", async () => {
    const url = new URL((await connect.GET()).headers.get("location")!);
    expect(url.origin + url.pathname).toBe("https://api.schwabapi.com/v1/oauth/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe("https://oliverwu1024.dev/api/schwab/callback");
    expect(url.searchParams.get("state")).toBe(jar.get("pf_schwab_state"));
    expect(url.href).not.toContain("app-secret");
  });

  it("stores tokens only for the login this browser started, once", async () => {
    jar.set("pf_schwab_state", "good");
    expect((await back("code=c&state=evil")).headers.get("location")).toContain("connect=failed");
    expect((await back("code=c&state=good")).headers.get("location")).toContain("connect=failed"); // state already used up
    expect(calls).toEqual([]);
    jar.set("pf_schwab_state", "good");
    expect((await back("code=c%40&state=good")).headers.get("location")).toBe("/portfolio/stocks");
    expect(new URLSearchParams(calls[0].body).get("code")).toBe("c@");
    expect(docs.get("schwab-tokens")).toMatchObject({ access: "acc-new", refresh: "ref-new" });
  });

  it("accepts a pasted 127.0.0.1 address from this login only", async () => {
    vi.stubEnv("SCHWAB_CALLBACK_URL", "https://127.0.0.1");
    jar.set("pf_schwab_state", "good");
    const paste = (url: string) => {
      const fd = new FormData();
      fd.set("url", url);
      return finishSignIn({ ok: false }, fd);
    };
    expect((await paste("nonsense")).ok).toBe(false);
    expect((await paste("https://evil.com/?code=c&state=good")).ok).toBe(false);
    expect((await paste("https://127.0.0.1/?code=c&state=bad")).ok).toBe(false);
    expect((await paste("https://127.0.0.1/?code=c&session=x&state=good")).ok).toBe(true);
  });
});

describe("tokens", () => {
  it("reuses a fresh token and renews an old one without extending the 7 days", async () => {
    docs.set("schwab-tokens", tokens());
    await schwabGet("/x");
    expect(calls).toHaveLength(1);
    const connectedAt = Date.now() - 3 * DAY;
    docs.set("schwab-tokens", tokens({ accessExpires: 0, connectedAt }));
    await schwabGet("/x");
    expect(calls.at(-1)!.auth).toBe("Bearer acc-new");
    expect(docs.get("schwab-tokens")).toMatchObject({ connectedAt, refresh: "ref-new" });
  });

  it("renews once on a 401, then gives up", async () => {
    docs.set("schwab-tokens", tokens());
    apiStatus = [401, 200];
    await schwabGet("/x");
    apiStatus = [401, 401];
    await expect(schwabGet("/x")).rejects.toThrow("401");
  });

  it("asks for a new login after 7 days or a refusal, and stops retrying", async () => {
    docs.set("schwab-tokens", tokens({ connectedAt: Date.now() - 7 * DAY }));
    await expect(schwabGet("/x")).rejects.toThrow(SchwabSignInNeeded);
    docs.set("schwab-tokens", tokens({ accessExpires: 0 }));
    tokenStatus = 400;
    await expect(schwabGet("/x")).rejects.toThrow(SchwabSignInNeeded);
    calls.length = 0;
    await expect(schwabGet("/x")).rejects.toThrow(SchwabSignInNeeded);
    expect(calls).toEqual([]);
  });
});

describe("positions", () => {
  it("keeps the last known positions when Schwab can't be read", async () => {
    expect(await getBrokerage()).toMatchObject({ status: "disconnected", data: null });
    docs.set("schwab-tokens", tokens());
    expect(await getBrokerage()).toMatchObject({ status: "ok", data: { totalUsd: 100 } });
    apiStatus = [500];
    expect(await getBrokerage()).toMatchObject({ status: "error", data: { totalUsd: 100 } });
    docs.set("schwab-tokens", tokens({ connectedAt: 0 }));
    expect(await getBrokerage()).toMatchObject({ status: "expired", data: { totalUsd: 100 } });
    await disconnectSchwab();
    expect(await getBrokerage()).toMatchObject({ status: "disconnected", data: null });
  });

  it("is off without app keys", async () => {
    vi.stubEnv("SCHWAB_CLIENT_SECRET", "");
    expect((await getBrokerage()).status).toBe("off");
    expect((await connect.GET()).status).toBe(404);
  });
});

describe("order preview", () => {
  const form = (amount = "5") => {
    const fd = new FormData();
    fd.set("symbol", "VOO");
    fd.set("amount", amount);
    return fd;
  };

  it("is owner only", async () => {
    isOwner.mockResolvedValue(false);
    docs.set("schwab-tokens", tokens());
    expect(await previewBuy({ ok: false }, form())).toEqual({ ok: false, message: "Not found." });
    expect(calls).toEqual([]);
  });

  it("sends previews only, never an order, and hides the account", async () => {
    docs.set("schwab-tokens", tokens());
    const r = await previewBuy({ ok: false }, form());
    expect(r).toMatchObject({ ok: true, priceUsd: 50, checks: [{ verdict: "accepted" }, { verdict: "accepted" }, { verdict: "accepted" }] });
    const posts = calls.filter((c) => c.body);
    expect(posts).toHaveLength(3);
    expect(posts.every((c) => c.url.endsWith("/previewOrder"))).toBe(true);
    expect(calls.some((c) => /\/orders/.test(c.url))).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/12345678|A{20}/);
  });

  it("stops over-limit amounts, and only warns when a preview exceeds the cash", async () => {
    docs.set("schwab-tokens", tokens());
    expect((await previewBuy({ ok: false }, form("1001"))).ok).toBe(false);
    expect(calls.some((c) => c.url.endsWith("/previewOrder"))).toBe(false);
    expect(await previewBuy({ ok: false }, form("101"))).toMatchObject({ ok: true, overCash: true }); // $100 cash
    expect(await previewBuy({ ok: false }, form("99"))).toMatchObject({ ok: true, overCash: false });
  });
});
