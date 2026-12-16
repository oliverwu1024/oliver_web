import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.fn();
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined), set: (k: string, v: string) => void jar.set(k, v) }) }));
vi.mock("@/auth", () => ({ auth: () => auth() }));

const { isOwner } = await import("@/lib/portfolio/access");

describe("isOwner (the gate every portfolio page and action calls)", () => {
  beforeEach(() => {
    auth.mockReset();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PORTFOLIO_DEV_BYPASS", "");
    vi.stubEnv("ALLOWED_GITHUB_ID", "12345");
  });

  it("denies when nobody is signed in", async () => {
    auth.mockResolvedValue(null);
    expect(await isOwner()).toBe(false);
  });

  it("denies a different GitHub account", async () => {
    auth.mockResolvedValue({ user: { githubId: "99999" } });
    expect(await isOwner()).toBe(false);
  });

  it("denies everyone when ALLOWED_GITHUB_ID is not configured", async () => {
    vi.stubEnv("ALLOWED_GITHUB_ID", "");
    auth.mockResolvedValue({ user: { githubId: "" } });
    expect(await isOwner()).toBe(false);
  });

  it("allows the owner", async () => {
    auth.mockResolvedValue({ user: { githubId: "12345" } });
    expect(await isOwner()).toBe(true);
  });

  it("ignores the dev bypass outside development", async () => {
    vi.stubEnv("PORTFOLIO_DEV_BYPASS", "1");
    auth.mockResolvedValue(null);
    expect(await isOwner()).toBe(false);
  });

  it("honours the dev bypass only in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PORTFOLIO_DEV_BYPASS", "1");
    auth.mockResolvedValue(null);
    expect(await isOwner()).toBe(true);
  });
});
