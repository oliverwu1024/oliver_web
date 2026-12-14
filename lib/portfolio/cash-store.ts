import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Redis } from "@upstash/redis";
import type { CashAccount } from "./cash-shared";

/**
 * Manually entered cash accounts.
 *
 * Storage: Upstash Redis in production (Vercel has no writable disk), or a
 * local gitignored file (.data/cash.json) in development. The whole list is
 * encrypted with AES-256-GCM using CASH_ENCRYPTION_KEY before it is stored,
 * so the storage provider only ever sees ciphertext.
 */

const REDIS_KEY = "portfolio:cash:v1";
const LOCAL_FILE = path.join(process.cwd(), ".data", "cash.json");

function getKey(): Buffer {
  const raw = process.env.CASH_ENCRYPTION_KEY;
  if (!raw) throw new Error("CASH_ENCRYPTION_KEY is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("CASH_ENCRYPTION_KEY must be 32 bytes (base64)");
  return key;
}

function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

function decrypt(blob: string): string {
  const [v, iv, tag, data] = blob.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Unrecognised cash data format");
  const decipher = createDecipheriv("aes-256-gcm", getKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

function redis(): Redis | null {
  // Accept both Upstash's own names and the ones Vercel's integration injects.
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  return url && token ? new Redis({ url, token }) : null;
}

type Backend = "redis" | "file";

export function storageBackend(): Backend | null {
  if (redis()) return "redis";
  if (process.env.NODE_ENV === "development") return "file";
  return null;
}

async function readBlob(): Promise<string | null> {
  const backend = storageBackend();
  if (backend === "redis") return (await redis()!.get<string>(REDIS_KEY)) ?? null;
  if (backend === "file") {
    try {
      return await fs.readFile(LOCAL_FILE, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }
  throw new Error("Cash storage not configured (set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN)");
}

async function writeBlob(blob: string): Promise<void> {
  const backend = storageBackend();
  if (backend === "redis") {
    await redis()!.set(REDIS_KEY, blob);
    return;
  }
  if (backend === "file") {
    await fs.mkdir(path.dirname(LOCAL_FILE), { recursive: true });
    await fs.writeFile(LOCAL_FILE, blob, { mode: 0o600 });
    return;
  }
  throw new Error("Cash storage not configured (set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN)");
}

export async function loadAccounts(): Promise<CashAccount[]> {
  const blob = await readBlob();
  if (!blob) return [];
  const parsed = JSON.parse(decrypt(blob)) as CashAccount[];
  return Array.isArray(parsed) ? parsed : [];
}

export async function saveAccounts(accounts: CashAccount[]): Promise<void> {
  await writeBlob(encrypt(JSON.stringify(accounts)));
}
