/** Compares an answer from this site with the Rust server's. Pure. Also used by server/compare.mjs, so no imports. */

export interface Difference {
  path: string;
  a: unknown;
  b: unknown;
  /** How far apart, as a share. Infinity when it isn't a matter of size. */
  gap: number;
}

/** Prices move between two requests, so a live number may differ a little. */
export const ROOM = 0.004;

export function differences(a: unknown, b: unknown, path = "", out: Difference[] = []): Difference[] {
  if (typeof a === "number" && typeof b === "number") {
    const gap = Math.abs(a - b);
    const size = Math.max(Math.abs(a), Math.abs(b));
    // Percentages are compared in points: 0.1% against 0.2% isn't "double".
    if (gap > 1e-9 * size) out.push({ path, a, b, gap: gap / (/(Pct|pct|score|rsiDaily|rsiWeekly)$/.test(path) ? Math.max(100, size) : size) });
  } else if (a && b && typeof a === "object" && typeof b === "object") {
    const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) differences(x[k], y[k], path ? `${path}.${k}` : k, out);
  } else if (a !== b) out.push({ path, a, b, gap: Infinity });
  return out;
}

/** What a row is about, whatever its place in the list. Null when it doesn't say. */
function identity(v: unknown): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.url === "string") return o.url;
  if (typeof o.symbol === "string") return [o.market, o.symbol, o.walletLabel ?? o.wallet, o.chain, o.kind, o.protocol].join("|");
  if (typeof o.key === "string") return o.key;
  return null;
}

/** Puts both sides' rows in the same order, with a gap where only one side has a row. */
export function align(a: unknown, b: unknown): [unknown, unknown] {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length + b.length > 0 && [...a, ...b].every((v) => identity(v) !== null)) {
      const named = (rows: unknown[]) => {
        const seen = new Map<string, number>();
        return new Map(rows.map((v) => {
          const id = identity(v)!;
          const n = seen.get(id) ?? 0;
          seen.set(id, n + 1);
          return [`${id}#${n}`, v];
        }));
      };
      const [x, y] = [named(a), named(b)];
      const pairs = [...new Set([...x.keys(), ...y.keys()])].map((k) => align(x.get(k), y.get(k)));
      return [pairs.map((p) => p[0]), pairs.map((p) => p[1])];
    }
    if ([...a, ...b].every((v) => typeof v === "string")) return [[...a].sort(), [...b].sort()];
    return [a, b];
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
    const [p, q]: Record<string, unknown>[] = [{ ...x }, { ...y }];
    for (const k of Object.keys(x)) if (k in y) [p[k], q[k]] = align(x[k], y[k]);
    return [p, q];
  }
  return [a, b];
}
