/**
 * Open a backup the bot sent you:
 *
 *   node --env-file=.env.local scripts/open-backup.mjs portfolio-backup-2026-12-20.json
 *
 * Prints what is inside. Add --out <folder> to write the readable files there
 * (they are NOT encrypted, so delete them afterwards).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { open, parseKey } from "../lib/portfolio/box.mjs";

/** @param {string} text @param {string | undefined} key @returns {Record<string, unknown>} */
export function openBackup(text, key) {
  const file = JSON.parse(text);
  if (file?.format !== "portfolio-backup" || file.version !== 1) throw new Error("This isn't a portfolio backup");
  const k = parseKey(key, "DATA_ENCRYPTION_KEY");
  return Object.fromEntries(
    Object.entries(file.documents).map(([name, box]) => {
      if (!/^[a-z-]+$/.test(name)) throw new Error("Unexpected document name");
      try {
        return [name, JSON.parse(open(k, String(box)))];
      } catch {
        throw new Error(`Couldn't open "${name}": wrong key, or the file is damaged`);
      }
    }),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const [path, flag, out] = process.argv.slice(2);
    if (!path) throw new Error("Usage: node --env-file=.env.local scripts/open-backup.mjs <file> [--out <folder>]");
    const docs = openBackup(readFileSync(path, "utf8"), process.env.DATA_ENCRYPTION_KEY);
    for (const [name, doc] of Object.entries(docs)) {
      console.log(`✓ ${name}: ${Array.isArray(doc) ? `${doc.length} entries` : "ok"}`);
      if (flag === "--out" && out) {
        mkdirSync(out, { recursive: true, mode: 0o700 });
        writeFileSync(join(out, `${name}.json`), JSON.stringify(doc, null, 2), { mode: 0o600 });
      }
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
