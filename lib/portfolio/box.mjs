import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM boxes: "<version>.<iv>.<tag>.<ciphertext>", base64 parts. Plain
 * JavaScript so scripts/open-backup.mjs can use it without a build.
 */

/** @param {string | undefined} raw @param {string} name @returns {Buffer} */
export function parseKey(raw, name) {
  if (!raw?.trim()) throw new Error(`${name} is not set`);
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) throw new Error(`${name} must be 32 bytes (base64)`);
  return key;
}

/** @param {string} version @param {Buffer} key @param {string} plain @returns {string} */
export function seal(version, key, plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [version, iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

/** Throws if the key is wrong or the box was changed. @param {Buffer} key @param {string} box @returns {string} */
export function open(key, box) {
  const [version, iv, tag, data] = box.split(".");
  if (!version || !iv || !tag || !data) throw new Error("Unrecognised stored data format");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}
