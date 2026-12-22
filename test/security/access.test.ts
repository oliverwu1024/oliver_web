import { beforeEach, describe, expect, it, vi } from "vitest";

const isSession = vi.fn();
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined) }) }));
vi.mock("@/lib/desk/session", () => ({ SESSION_COOKIE: "desk", sessionIsOwners: (v: string | undefined) => isSession(v) }));

const { isOwner } = await import("@/lib/portfolio/access");

describe("isOwner (the gate every portfolio page and action calls)", () => {
  beforeEach(() => {
    jar.clear();
    isSession.mockReset().mockImplementation(async (v?: string) => v === "good");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PORTFOLIO_DEV_BYPASS", "");
    vi.stubEnv("ALLOWED_GITHUB_ID", "12345");
  });

  it("denies when nobody is signed in", async () => {
    expect(await isOwner()).toBe(false);
  });

  it("denies a session that isn't one of the owner's", async () => {
    jar.set("desk", "someone-else");
    expect(await isOwner()).toBe(false);
  });

  it("denies everyone when ALLOWED_GITHUB_ID is not configured", async () => {
    vi.stubEnv("ALLOWED_GITHUB_ID", "");
    jar.set("desk", "good");
    expect(await isOwner()).toBe(false);
  });

  it("allows the owner", async () => {
    jar.set("desk", "good");
    expect(await isOwner()).toBe(true);
  });

  it("ignores the dev bypass outside development", async () => {
    vi.stubEnv("PORTFOLIO_DEV_BYPASS", "1");
    expect(await isOwner()).toBe(false);
  });

  it("honours the dev bypass only in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PORTFOLIO_DEV_BYPASS", "1");
    expect(await isOwner()).toBe(true);
  });
});
