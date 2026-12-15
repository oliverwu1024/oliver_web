import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { open, parseKey, seal } from "./box.mjs";
import { getRedis } from "./redis";

/**
 * Encrypted JSON documents for the private portfolio: cash, journal, briefs,
 * tokens, orders and the rest. Storage: Upstash Redis in production (Vercel has
 * no writable disk), or a gitignored local file under .data/ in development.
 * Everything is AES-256-GCM encrypted first, so the storage provider only ever
 * sees ciphertext.
 *
 * Two keys can coexist. Each box says which one locked it: "v1" is
 * CASH_ENCRYPTION_KEY, "v2" is DATA_ENCRYPTION_KEY. New data uses
 * DATA_ENCRYPTION_KEY as soon as it is set; key-rotation.ts converts the rest.
 */

export type Backend = "redis" | "file";

export const hasDataKey = () => !!process.env.DATA_ENCRYPTION_KEY?.trim();
const oldKey = () => parseKey(process.env.CASH_ENCRYPTION_KEY, "CASH_ENCRYPTION_KEY");
const dataKey = () => parseKey(process.env.DATA_ENCRYPTION_KEY, "DATA_ENCRYPTION_KEY");

const encrypt = (plain: string) => (hasDataKey() ? seal("v2", dataKey(), plain) : seal("v1", oldKey(), plain));

function decrypt(blob: string): string {
  if (blob.startsWith("v2.")) return open(dataKey(), blob);
  if (blob.startsWith("v1.")) return open(oldKey(), blob);
  throw new Error("Unrecognised stored data format");
}

/**
 * Does this fingerprint belong to the key in use? Lets the owner confirm that a
 * saved copy is the live key when the host won't show it. A fingerprint is
 * sha256("key-check:" + raw key bytes); the key is random, so it reveals nothing.
 */
export function keyFingerprintMatches(hex: unknown): boolean {
  if (typeof hex !== "string" || !/^[0-9a-f]{64}$/.test(hex)) return false;
  const key = hasDataKey() ? dataKey() : oldKey();
  return timingSafeEqual(Buffer.from(hex, "hex"), createHash("sha256").update("key-check:").update(key).digest());
}

export function storageBackend(): Backend | null {
  if (getRedis()) return "redis";
  if (process.env.NODE_ENV === "development") return "file";
  return null;
}

const NOT_CONFIGURED =
  "Storage not configured (connect Upstash Redis to this project's Production environment)";

/**
 * `name` is a fixed identifier like "cash", or one ending in a validated
 * ticker. Anything that could leave the .data directory is refused.
 */
function safeName(name: string) {
  if (!/^[a-z][A-Za-z0-9.\-]*$/.test(name)) throw new Error("Invalid document name");
  return name;
}

function localFile(name: string) {
  return path.join(process.cwd(), ".data", `${safeName(name)}.json`);
}

const redisKey = (name: string) => `portfolio:${safeName(name)}:v1`; // "v1" here is the layout, not the encryption key

/** The stored box as it is, still encrypted. */
export async function readBox(name: string): Promise<string | null> {
  const backend = storageBackend();
  if (backend === "redis") return (await getRedis()!.get<string>(redisKey(name))) ?? null;
  if (backend !== "file") throw new Error(NOT_CONFIGURED);
  try {
    return await fs.readFile(localFile(name), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return null;
  }
}

async function writeBox(name: string, box: string): Promise<void> {
  const backend = storageBackend();
  if (backend === "redis") {
    await getRedis()!.set(redisKey(name), box);
  } else if (backend === "file") {
    await fs.mkdir(path.dirname(localFile(name)), { recursive: true });
    await fs.writeFile(localFile(name), box, { mode: 0o600 });
  } else {
    throw new Error(NOT_CONFIGURED);
  }
}

export async function readEncrypted<T>(name: string): Promise<T | null> {
  const box = await readBox(name);
  return box ? (JSON.parse(decrypt(box)) as T) : null;
}

export const writeEncrypted = (name: string, value: unknown): Promise<void> => writeBox(name, encrypt(JSON.stringify(value)));

/** Names of every stored document. */
export async function listDocuments(): Promise<string[]> {
  if (storageBackend() === "file") {
    const files = await fs.readdir(path.join(process.cwd(), ".data")).catch(() => [] as string[]);
    return files.flatMap((f) => (f.endsWith(".json") ? [f.slice(0, -5)] : []));
  }
  const redis = getRedis();
  if (!redis) throw new Error(NOT_CONFIGURED);
  const names = new Set<string>();
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, { match: "portfolio:*:v1", count: 200 });
    for (const k of keys) names.add(k.slice("portfolio:".length, -":v1".length));
    cursor = String(next);
  } while (cursor !== "0");
  return [...names].filter((n) => /^[a-z][A-Za-z0-9.\-]*$/.test(n)).sort();
}

/**
 * Re-lock one document from the old key to the new one. The old box is copied
 * aside for 30 days first, the new one is opened and compared before it is
 * stored, and it only replaces the exact box that was read, so a save made at
 * the same moment is never overwritten.
 */
export async function relock(name: string): Promise<"converted" | "already" | "changed" | "missing"> {
  const old = await readBox(name);
  if (!old) return "missing";
  if (old.startsWith("v2.")) {
    decrypt(old); // prove it opens
    return "already";
  }
  const plain = decrypt(old);
  const box = seal("v2", dataKey(), plain);
  if (decrypt(box) !== plain) throw new Error("Re-encrypted data didn't match");

  const redis = storageBackend() === "redis" ? getRedis() : null;
  if (!redis) {
    await writeBox(name, box);
  } else {
    await redis.set(`portfolio-before-rotation:${safeName(name)}`, old, { ex: 30 * 86_400 });
    const swapped = await redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2]) return 1 else return 0 end",
      [redisKey(name)],
      [old, box],
    );
    if (Number(swapped) !== 1) return "changed";
  }
  const stored = await readBox(name);
  if (!stored?.startsWith("v2.")) throw new Error("The new copy wasn't stored");
  if (stored === box) return "converted";
  decrypt(stored); // saved again since: that newer copy must open too
  return "converted";
}
