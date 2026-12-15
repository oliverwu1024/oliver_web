import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getRedis } from "./redis";

/**
 * Encrypted JSON documents for the private portfolio (cash accounts,
 * snapshots). Storage: Upstash Redis in production (Vercel has no writable
 * disk), or a gitignored local file under .data/ in development. Values are
 * AES-256-GCM encrypted with CASH_ENCRYPTION_KEY before they are stored, so
 * the storage provider only ever sees ciphertext.
 */

export type Backend = "redis" | "file";

function getKey(): Buffer {
  const raw = process.env.CASH_ENCRYPTION_KEY;
  if (!raw) throw new Error("CASH_ENCRYPTION_KEY is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("CASH_ENCRYPTION_KEY must be 32 bytes (base64)");
  return key;
}

/**
 * Does this fingerprint belong to the key in use? Lets the owner confirm that a
 * saved copy is the live key when the host won't show it. A fingerprint is
 * sha256("key-check:" + raw key bytes); the key is random, so it reveals nothing.
 */
export function keyFingerprintMatches(hex: unknown): boolean {
  if (typeof hex !== "string" || !/^[0-9a-f]{64}$/.test(hex)) return false;
  return timingSafeEqual(Buffer.from(hex, "hex"), createHash("sha256").update("key-check:").update(getKey()).digest());
}

function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

function decrypt(blob: string): string {
  const [v, iv, tag, data] = blob.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Unrecognised stored data format");
  const decipher = createDecipheriv("aes-256-gcm", getKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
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

export async function readEncrypted<T>(name: string): Promise<T | null> {
  const backend = storageBackend();
  let blob: string | null = null;
  if (backend === "redis") {
    blob = (await getRedis()!.get<string>(`portfolio:${safeName(name)}:v1`)) ?? null;
  } else if (backend === "file") {
    try {
      blob = await fs.readFile(localFile(name), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  } else {
    throw new Error(NOT_CONFIGURED);
  }
  return blob ? (JSON.parse(decrypt(blob)) as T) : null;
}

export async function writeEncrypted(name: string, value: unknown): Promise<void> {
  const blob = encrypt(JSON.stringify(value));
  const backend = storageBackend();
  if (backend === "redis") {
    await getRedis()!.set(`portfolio:${safeName(name)}:v1`, blob);
  } else if (backend === "file") {
    await fs.mkdir(path.dirname(localFile(name)), { recursive: true });
    await fs.writeFile(localFile(name), blob, { mode: 0o600 });
  } else {
    throw new Error(NOT_CONFIGURED);
  }
}
