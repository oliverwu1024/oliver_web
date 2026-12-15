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
