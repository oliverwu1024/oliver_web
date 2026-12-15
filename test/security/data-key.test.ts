import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openBackup } from "@/scripts/open-backup.mjs";

// A small Redis: strings, NX, scan, and the one compare-and-set script the store uses.
const db = new Map<string, string>();
let beforeSwap = () => {};
const redis = {
  get: async (k: string) => db.get(k) ?? null,
  set: async (k: string, v: unknown, o?: { nx?: boolean }) => (o?.nx && db.has(k) ? null : (db.set(k, String(v)), "OK")),
  del: async (k: string) => db.delete(k),
  scan: async (cursor: string) => {
    const keys = [...db.keys()].filter((k) => k.startsWith("portfolio:") && k.endsWith(":v1"));
    const half = Math.ceil(keys.length / 2);
    return cursor === "0" ? ["7", keys.slice(0, half)] : ["0", keys.slice(half)];
  },
  eval: async (_: string, [k]: string[], [old, next]: string[]) => {
    beforeSwap();
    if (db.get(k) !== old) return 0;
    db.set(k, next);
    return 1;
  },
};
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/portfolio/redis", () => ({ getRedis: () => redis, MARKET_DATA_TAG: "x" }));
const { readEncrypted, writeEncrypted } = await import("@/lib/portfolio/secure-store");
const { POST } = await import("@/app/api/jobs/[job]/route");

const key = () => randomBytes(32).toString("base64");
const OLD = key();
const NEW = key();
const files: { name: string; text: string }[] = [];
const job = async (name: string, auth = "Bearer job") => {
  const r = await POST(new Request(`https://x.test/api/jobs/${name}`, { method: "POST", headers: { authorization: auth } }), { params: Promise.resolve({ job: name }) });
  return r.status === 200 ? r.json() : r.status;
};
const versions = () => [...db].filter(([k]) => k.endsWith(":v1") && k.startsWith("portfolio:")).map(([, v]) => v.slice(0, 2));

beforeEach(async () => {
  db.clear();
  files.length = 0;
  beforeSwap = () => {};
  vi.stubEnv("JOBS_SECRET", "job");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:t");
  vi.stubEnv("ALLOWED_TELEGRAM_USER_ID", "42");
  vi.stubEnv("CASH_ENCRYPTION_KEY", OLD);
  vi.stubEnv("DATA_ENCRYPTION_KEY", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, init: { body: FormData }) => {
    expect(String(url)).toMatch(/^https:\/\/api\.telegram\.org\/.*\/sendDocument$/);
    const f = init.body.get("document") as File;
    files.push({ name: f.name, text: await f.text() });
    return Response.json({ ok: true });
  });
  await writeEncrypted("cash", [{ bank: "A", amount: 5 }]);
  await writeEncrypted("journal", [{ thesis: "cheap ₿" }]);
  await writeEncrypted("schwab-tokens", { refresh: "secret" });
  db.set("portfolio:once:order:1", "1");
});

describe("changing the key", () => {
  it("does nothing until the new key exists", async () => {
    expect(await job("rotate-key")).toMatchObject({ status: "no-new-key" });
    expect(await job("rotate-key", "Bearer x")).toBe(404);
    expect(versions()).toEqual(["v1", "v1", "v1"]);
  });

  it("reads old data and writes new data while both keys are set", async () => {
    vi.stubEnv("DATA_ENCRYPTION_KEY", NEW);
    expect(await readEncrypted("cash")).toEqual([{ bank: "A", amount: 5 }]);
    await writeEncrypted("cash", [1]);
    expect(await readEncrypted("cash")).toEqual([1]);
    expect(versions().sort()).toEqual(["v1", "v1", "v2"]);
  });

  it("converts everything, after which the old key is no longer needed", async () => {
    vi.stubEnv("DATA_ENCRYPTION_KEY", NEW);
    expect(await job("rotate-key")).toEqual({ status: "done", converted: 3, already: 0, failed: 0 });
    expect(await job("rotate-key")).toEqual({ status: "done", converted: 0, already: 3, failed: 0 });
    vi.stubEnv("CASH_ENCRYPTION_KEY", "");
    expect(await readEncrypted("journal")).toEqual([{ thesis: "cheap ₿" }]);
    expect(await readEncrypted("schwab-tokens")).toEqual({ refresh: "secret" });
    expect(db.get("portfolio-before-rotation:cash")).toMatch(/^v1\./);
    expect(db.get("portfolio:once:order:1")).toBe("1");
  });

  it("never overwrites something saved at the same moment", async () => {
    vi.stubEnv("DATA_ENCRYPTION_KEY", NEW);
    const newer = await (async () => {
      await writeEncrypted("cash", ["newer"]);
      return db.get("portfolio:cash:v1")!;
    })();
    vi.stubEnv("DATA_ENCRYPTION_KEY", "");
    await writeEncrypted("cash", ["old"]);
    vi.stubEnv("DATA_ENCRYPTION_KEY", NEW);
    beforeSwap = () => void db.set("portfolio:cash:v1", newer);
    expect(await job("rotate-key")).toMatchObject({ status: "done", failed: 0 });
    expect(await readEncrypted("cash")).toEqual(["newer"]);
  });

  it("reports a document it can't open, and leaves it alone", async () => {
    vi.stubEnv("CASH_ENCRYPTION_KEY", key());
    await writeEncrypted("targets", { BTC: 100 });
    const damaged = db.get("portfolio:targets:v1");
    vi.stubEnv("CASH_ENCRYPTION_KEY", OLD);
    vi.stubEnv("DATA_ENCRYPTION_KEY", NEW);
    expect(await job("rotate-key")).toEqual({ status: "incomplete", converted: 3, already: 0, failed: 1 });
    expect(db.get("portfolio:targets:v1")).toBe(damaged);
  });
});

describe("backups", () => {
  it("waits until you hold the key that opens them", async () => {
    expect(await job("backup")).toEqual({ status: "no-new-key" });
    vi.stubEnv("DATA_ENCRYPTION_KEY", NEW);
    expect(await job("backup")).toEqual({ status: "rotate-first" });
    expect(files).toEqual([]);
  });

  it("sends a locked file that opens with the new key only, without any login", async () => {
    vi.stubEnv("DATA_ENCRYPTION_KEY", NEW);
    await job("rotate-key");
    expect(await job("backup")).toEqual({ status: "sent" });
    const { name, text } = files[0];
    expect(name).toMatch(/^portfolio-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(text).not.toMatch(/cheap|schwab/);
    expect(openBackup(text, NEW)).toEqual({ cash: [{ bank: "A", amount: 5 }], journal: [{ thesis: "cheap ₿" }] });
    expect(() => openBackup(text, OLD)).toThrow(/wrong key/);
    expect(() => openBackup("{}", NEW)).toThrow();
  });
});
