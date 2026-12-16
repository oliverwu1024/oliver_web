import { beforeEach, describe, expect, it, vi } from "vitest";

let owner = true;
let settingsDown = false;
const siteDid: string[] = [];
const here = (what: string) => async () => (siteDid.push(what), { done: true, ok: true, message: "site" });
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: async () => owner }));
vi.mock("@/app/portfolio/stocks/order-actions", () => ({ reviewBuy: here("review"), confirmBuy: here("confirm"), cancelOrder: here("cancel"), cancelScheduled: here("cancel-scheduled"), lookupStock: async () => ({}) }));
vi.mock("@/lib/schwab/oauth", () => ({
  authorizeUrl: () => "https://schwab.test/site", exchangeCode: async () => (siteDid.push("exchange"), true), disconnect: async () => void siteDid.push("disconnect"),
  schwabConfigured: () => true, accessToken: async () => "t", SchwabSignInNeeded: class extends Error {},
}));
vi.mock("@/lib/schwab/brokerage", () => ({ forgetPositions: async () => {} }));
vi.mock("@/lib/desk/server-settings", () => ({ shareSettings: async () => { if (settingsDown) throw new Error("down"); } }));
const { POST } = await import("@/app/api/desk/orders/route");
const { disconnectFromSchwab, finishSchwabSignIn, schwabSignInUrl } = await import("@/lib/desk/rust-stocks");
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const send = async (body: unknown, origin = "https://x.test") =>
  POST(new Request("https://x.test/api/desk/orders", { method: "POST", headers: { origin }, body: JSON.stringify(body) }));
const sent = () => rust.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))]);
const order = { symbol: "VOO", size: "50" };

beforeEach(() => {
  owner = true;
  settingsDown = false;
  siteDid.length = 0;
  rust.mockReset().mockImplementation(async () => Response.json({ done: true, ok: true, message: "rust" }));
  vi.stubGlobal("fetch", rust);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("RUST_JOBS", "stocks,buying");
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
});

describe("buying through Rust", () => {
  it("stays here until buying itself is moved", async () => {
    vi.stubEnv("RUST_JOBS", "pages,stocks,changes");
    await send({ do: "confirm", id: "1" });
    expect(siteDid).toEqual(["confirm"]);
    expect(rust).not.toHaveBeenCalled();
  });

  it("passes on the order to review, and only the id to confirm", async () => {
    await send({ do: "review", id: "x", order });
    expect(await (await send({ do: "confirm", id: "1", order: { ...order, size: "999" }, shares: 9 })).json()).toMatchObject({ message: "rust" });
    expect(sent()).toEqual([["https://desk.test/api/desk/orders", { do: "review", order }], ["https://desk.test/api/desk/orders", { do: "confirm", id: "1" }]]);
    expect(siteDid).toEqual([]);
  });

  it("never reaches Rust for strangers, other websites or unknown steps", async () => {
    expect((await send({ do: "buy", order })).status).toBe(400);
    expect((await send({ do: "confirm", id: "1" }, "https://evil.test")).status).toBe(404);
    owner = false;
    expect((await send({ do: "confirm", id: "1" })).status).toBe(404);
    expect(rust).not.toHaveBeenCalled();
    expect(siteDid).toEqual([]);
  });

  it("never buys here when Rust's answer is lost, and says it is unclear", async () => {
    const broken: (() => Promise<Response>)[] = [
      async () => Promise.reject(new Error("timeout")), async () => Response.json({ error: "x" }, { status: 500 }),
      async () => new Response("Application failed to respond", { status: 502 }), async () => Response.json({ message: "busy" }, { status: 503 }), async () => new Response("Not Found", { status: 404 }),
    ];
    for (const answer of broken) {
      rust.mockImplementation(answer);
      for (const step of ["confirm", "cancel"]) expect(await (await send({ do: step, id: "1" })).json()).toMatchObject({ done: true, ok: false, message: expect.stringContaining("may or may not") });
      expect(await (await send({ do: "review", order })).json()).toEqual({ step: "form", message: expect.stringContaining("Nothing was bought") });
    }
    expect(siteDid).toEqual([]);
  });

  it("says nothing was bought only when Rust said so itself, or was never asked", async () => {
    rust.mockImplementation(async () => Response.json({ status: "not-ready" }, { status: 503 }));
    expect(await (await send({ do: "confirm", id: "1" })).json()).toMatchObject({ done: false, ok: false });
    rust.mockClear();
    settingsDown = true; // a lower limit might have been missed
    expect(await (await send({ do: "confirm", id: "1" })).json()).toMatchObject({ done: false, message: expect.stringContaining("Nothing was bought") });
    expect(rust).not.toHaveBeenCalled();
    expect(siteDid).toEqual([]);
  });
});

it("signs in to Schwab through Rust, and a code is only ever tried once", async () => {
  rust.mockImplementation(async (url) => Response.json(url.endsWith("start") ? { url: "https://schwab.test/rust" } : { ok: true }));
  expect(await schwabSignInUrl("s")).toBe("https://schwab.test/rust");
  expect(await finishSchwabSignIn("c")).toBe(true);
  expect(siteDid).toEqual([]);
  rust.mockImplementation(async () => Promise.reject(new Error("timeout")));
  expect(await schwabSignInUrl("s")).toBe("https://schwab.test/site");
  await expect(finishSchwabSignIn("c")).rejects.toThrow();
  expect(siteDid).toEqual([]);
  rust.mockImplementation(async () => Response.json({ status: "not-ready" }, { status: 503 }));
  expect(await finishSchwabSignIn("c")).toBe(true);
  await disconnectFromSchwab();
  expect(siteDid).toEqual(["exchange", "disconnect"]);
});
