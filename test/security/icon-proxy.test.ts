import { beforeEach, describe, expect, it, vi } from "vitest";

const isOwner = vi.fn();
const upstream = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/portfolio/access", () => ({ isOwner: () => isOwner() }));

const { GET } = await import("@/app/api/portfolio/icon/route");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const call = (u: string) =>
  GET(new Request(`https://oliverwu1024.dev/api/portfolio/icon?u=${encodeURIComponent(u)}`));

describe("/api/portfolio/icon (server-side fetcher: SSRF / XSS hardening)", () => {
  beforeEach(() => {
    isOwner.mockReset().mockResolvedValue(true);
    upstream.mockReset().mockResolvedValue(
      new Response(PNG, { status: 200, headers: { "content-type": "image/png" } }),
    );
    vi.stubGlobal("fetch", upstream);
  });

  it("404s for non-owners without fetching anything", async () => {
    isOwner.mockResolvedValue(false);
    expect((await call("https://cdn.zerion.io/a.png")).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["plain http", "http://cdn.zerion.io/a.png"],
    ["non-allowlisted host", "https://example.com/a.png"],
    ["look-alike suffix", "https://cdn.zerion.io.evil.com/a.png"],
    ["look-alike prefix", "https://evilcdn.zerion.io.com/a.png"],
    ["internal address", "https://169.254.169.254/latest/meta-data"],
    ["localhost", "https://localhost/a.png"],
    ["custom port", "https://cdn.zerion.io:8443/a.png"],
    ["embedded credentials", "https://user:pass@cdn.zerion.io/a.png"],
    ["not a URL", "javascript:alert(1)"],
  ])("refuses %s without fetching", async (_, url) => {
    expect((await call(url)).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("does not follow redirects (could point anywhere)", async () => {
    upstream.mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }));
    expect((await call("https://cdn.zerion.io/a.png")).status).toBe(404);
    expect(upstream.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it("refuses non-image content (e.g. HTML that could run script)", async () => {
    upstream.mockResolvedValue(new Response("<script>alert(1)</script>", { headers: { "content-type": "text/html" } }));
    expect((await call("https://cdn.zerion.io/a.png")).status).toBe(404);
  });

  it("refuses oversized images", async () => {
    upstream.mockResolvedValue(new Response(new Uint8Array(600 * 1024), { headers: { "content-type": "image/png" } }));
    expect((await call("https://cdn.zerion.io/a.png")).status).toBe(404);
  });

  it("serves allowlisted images sandboxed", async () => {
    const res = await call("https://cdn.zerion.io/a.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("allows subdomains of allowlisted hosts", async () => {
    expect((await call("https://assets.coingecko.com/coins/images/1/small/bitcoin.png")).status).toBe(200);
  });
});
