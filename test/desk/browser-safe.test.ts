import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
const locate = (from: string, spec: string) => {
  const base = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? join(dirname(from), spec) : null;
  return base && [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => /\.\w+$/.test(f) && existsSync(f));
};

it("nothing the desk runs in the browser pulls in server code", () => {
  const seen = new Map<string, string>(files("desk").map((f) => [f, f]));
  for (const [file, trail] of seen) {
    const src = readFileSync(file, "utf8");
    if (/^["']use server["']/m.test(src)) continue; // the browser only gets a reference to these
    expect(src, trail).not.toMatch(/^import ["']server-only["']|from ["'](next\/|node:)/m);
    for (const [, spec] of src.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm)) {
      const next = locate(file, spec);
      if (next && !seen.has(next)) seen.set(next, `${trail} > ${next}`);
    }
  }
  expect(seen.size).toBeGreaterThan(20);
});
