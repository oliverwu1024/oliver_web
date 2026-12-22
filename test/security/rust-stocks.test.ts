import { beforeEach, describe, expect, it, vi } from "vitest";

let owner = true;
let settingsDown = false;
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: async () => owner }));
vi.mock("@/lib/desk/server-settings", () => ({ shareSettings: async () => { if (settingsDown) throw new Error("down"); } }));
const { POST } = await import("@/app/api/desk/orders/route");
const rust = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const send = async (body: unknown, origin = "https://x.test") =>
  POST(new Request("https://x.test/api/desk/orders", { method: "POST", headers: { origin }, body: JSON.stringify(body) }));
const sent = () => rust.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))]);
const order = { symbol: "VOO", size: "50" };

beforeEach(() => {
  owner = true;
  settingsDown = false;
  rust.mockReset().mockImplementation(async () => Response.json({ done: true, ok: true, message: "rust" }));
  vi.stubGlobal("fetch", rust);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("DESK_SERVER_URL", "https://desk.test");
  vi.stubEnv("DESK_SERVER_SECRET", "made-up-secret-for-this-test");
});

describe("buying, which only Rust does", () => {
  it("passes on the order to review, and only the id to confirm", async () => {
    await send({ do: "review", id: "x", order });
    expect(await (await send({ do: "confirm", id: "1", order: { ...order, size: "999" }, shares: 9 })).json()).toMatchObject({ message: "rust" });
    expect(sent()).toEqual([["https://desk.test/api/desk/orders", { do: "review", order }], ["https://desk.test/api/desk/orders", { do: "confirm", id: "1" }]]);
  });

  it("never reaches Rust for strangers, other websites or unknown steps", async () => {
    expect((await send({ do: "buy", order })).status).toBe(400);
    expect((await send({ do: "confirm", id: "1" }, "https://evil.test")).status).toBe(404);
    owner = false;
    expect((await send({ do: "confirm", id: "1" })).status).toBe(404);
    expect(rust).not.toHaveBeenCalled();
  });

  it("says it is unclear when Rust's answer is lost, so nothing is tried twice", async () => {
    const broken: (() => Promise<Response>)[] = [
      async () => Promise.reject(new Error("timeout")), async () => Response.json({ error: "x" }, { status: 500 }),
      async () => new Response("Application failed to respond", { status: 502 }), async () => Response.json({ message: "busy" }, { status: 503 }), async () => new Response("Not Found", { status: 404 }),
    ];
    for (const answer of broken) {
      rust.mockImplementation(answer);
      for (const step of ["confirm", "cancel"]) expect(await (await send({ do: step, id: "1" })).json()).toMatchObject({ done: true, ok: false, message: expect.stringContaining("may or may not") });
      expect(await (await send({ do: "review", order })).json()).toEqual({ step: "form", message: expect.stringContaining("Nothing was bought") });
    }
  });

  it("says nothing was bought only when Rust said so itself, or was never asked", async () => {
    rust.mockImplementation(async () => Response.json({ status: "not-ready" }, { status: 503 }));
    expect(await (await send({ do: "confirm", id: "1" })).json()).toMatchObject({ done: false, ok: false });
    rust.mockClear();
    settingsDown = true; // a lower limit might have been missed
    expect(await (await send({ do: "confirm", id: "1" })).json()).toMatchObject({ done: false, message: expect.stringContaining("Nothing was bought") });
    expect(rust).not.toHaveBeenCalled();
  });
});
