import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { newAddress } from "@/lib/desk/moved";

let session: unknown = null;
vi.mock("@/auth", () => ({ auth: (fn: (r: unknown) => unknown) => (r: object) => fn(Object.assign(r, { auth: session })) }));
const { proxy } = await import("@/proxy");
const visit = async (path: string, init: { method?: string; cookie?: string } = {}) =>
  (await (proxy as unknown as (r: NextRequest) => Response)(new NextRequest(`https://x.test${path}`, { method: init.method, headers: init.cookie ? { cookie: init.cookie } : {} }))) as Response;
const OLD = "pf_old_site=1";

beforeEach(() => void (session = { user: { githubId: "1" } }));

it("sends every old address to the page that replaced it", () => {
  const to = (u: string) => { const x = new URL(u, "https://x.test"); return newAddress(x.pathname, x.searchParams); };
  expect(to("/portfolio")).toBe("/desk");
  expect(to("/portfolio/insights")).toBe("/desk?page=radar");
  expect(to("/portfolio/stocks?connect=failed")).toBe("/desk?page=orders&connect=failed");
  expect(to("/portfolio/stocks/buy?symbol=VOO&amount=50.00")).toBe("/desk?page=buy&symbol=VOO&amount=50.00");
  expect(to("/portfolio/markets/stock/BRK.B?range=1y")).toBe("/desk?page=buy&symbol=BRK.B&range=1y");
  expect(to("/portfolio/markets/crypto/%E0")).toBe("/desk?page=crypto&a=crypto%3A%25E0");
  expect(to("/portfolio/constructor?page=x&next=https://evil.test")).toBe("/desk");
});

describe("the switch to the new pages", () => {
  it("still looks like nothing is there to anyone else", async () => {
    session = null;
    for (const p of ["/portfolio", "/portfolio?old=1", "/portfolio/cash", "/desk"]) {
      const res = await visit(p, { cookie: OLD });
      expect([res.status, res.headers.get("location"), res.headers.get("set-cookie")]).toEqual([404, null, null]);
    }
  });
  it("moves the owner, unless they asked for the old site", async () => {
    expect((await visit("/portfolio/cash")).headers.get("location")).toBe("https://x.test/desk?page=cash");
    expect((await visit("/desk")).headers.get("location")).toBeNull();
    const back = await visit("/portfolio?old=1");
    expect(back.headers.get("location")).toBe("https://x.test/portfolio");
    expect(back.headers.get("set-cookie")).toMatch(/pf_old_site=1;.*HttpOnly/i);
    expect((await visit("/portfolio/cash", { cookie: OLD })).headers.get("location")).toBeNull();
    const leave = await visit("/portfolio?old=0", { cookie: OLD });
    expect(leave.headers.get("location")).toBe("https://x.test/desk");
    expect(leave.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
  });
  it("never redirects a form, which could lose what was sent", async () => {
    expect((await visit("/portfolio/cash", { method: "POST" })).headers.get("location")).toBeNull();
  });
});
