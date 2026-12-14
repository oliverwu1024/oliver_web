/**
 * Target allocation, drift, and the "deploy $X" planner for a buyer who
 * never sells: new money goes to what is under target, tilted toward
 * assets the radar says are in a dip. Pure and client-safe.
 */

/** Asset key (chart symbol, or CASH for cash & stablecoins) → target % of portfolio. */
export type Targets = Record<string, number>;

export const CASH_KEY = "CASH";

export interface AllocationPosition {
  key: string;
  valueUsd: number;
  /** Radar dip score 0–100; null/undefined for cash or unscored assets. */
  dipScore?: number | null;
}

export interface DriftRow {
  key: string;
  valueUsd: number;
  currentPct: number;
  targetPct: number | null; // null = no target set
  driftPct: number | null; // current − target, percentage points
}

export interface DeployLine {
  key: string;
  amountUsd: number;
  /** % of the target reached after this buy. */
  afterPct: number;
  targetPct: number;
  dipScore: number | null;
}

export const MAX_TARGETS = 30;

/** Validate user-entered targets: known-looking keys, 0–100 each, summing to 100 (±0.5). */
export function validateTargets(raw: Record<string, unknown>): { ok: true; targets: Targets } | { ok: false; error: string } {
  const targets: Targets = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.\-]{0,14}$/.test(key)) return { ok: false, error: `“${k}” isn't a valid ticker.` };
    const pct = typeof v === "number" ? v : Number(String(v).trim());
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return { ok: false, error: `${key}: enter a % between 0 and 100.` };
    if (pct > 0) targets[key] = (targets[key] ?? 0) + Math.round(pct * 100) / 100;
  }
  const keys = Object.keys(targets);
  if (keys.length > MAX_TARGETS) return { ok: false, error: `At most ${MAX_TARGETS} targets.` };
  if (keys.length === 0) return { ok: true, targets };
  const sum = keys.reduce((a, k) => a + targets[k], 0);
  if (Math.abs(sum - 100) > 0.5) return { ok: false, error: `Targets add up to ${sum.toFixed(1)}% — they need to total 100%.` };
  return { ok: true, targets };
}

export function drift(positions: AllocationPosition[], targets: Targets): DriftRow[] {
  const byKey = new Map<string, number>();
  for (const p of positions) byKey.set(p.key, (byKey.get(p.key) ?? 0) + Math.max(p.valueUsd, 0));
  for (const k of Object.keys(targets)) if (!byKey.has(k)) byKey.set(k, 0);
  const total = [...byKey.values()].reduce((a, b) => a + b, 0);
  return [...byKey.entries()]
    .map(([key, valueUsd]) => {
      const currentPct = total > 0 ? (valueUsd / total) * 100 : 0;
      const targetPct = targets[key] ?? null;
      return { key, valueUsd, currentPct, targetPct, driftPct: targetPct == null ? null : currentPct - targetPct };
    })
    .sort((a, b) => (b.targetPct ?? -1) - (a.targetPct ?? -1) || b.valueUsd - a.valueUsd);
}

/** 0.5× at score 0, 1× at 50, 1.5× at 100. Cash and unscored assets stay at 1×. */
function tilt(score: number | null | undefined) {
  return score == null ? 1 : 0.5 + Math.min(100, Math.max(0, score)) / 100;
}

/**
 * Split `amountUsd` of new money across targeted assets. Underweight assets
 * are filled first, in proportion to how far below target they are times the
 * dip tilt, never past their target (water-filling). Money left once every
 * target is met is spread by target weight × tilt. Never sells anything.
 */
export function planDeploy(
  amountUsd: number,
  positions: AllocationPosition[],
  targets: Targets,
  opts: { useTilt?: boolean } = {},
): DeployLine[] {
  const keys = Object.keys(targets).filter((k) => targets[k] > 0);
  if (!(amountUsd > 0) || keys.length === 0) return [];
  const useTilt = opts.useTilt ?? true;

  const value = new Map<string, number>();
  const score = new Map<string, number | null>();
  for (const p of positions) {
    value.set(p.key, (value.get(p.key) ?? 0) + Math.max(p.valueUsd, 0));
    if (p.dipScore != null) score.set(p.key, p.dipScore);
  }
  const total = [...value.values()].reduce((a, b) => a + b, 0);
  const newTotal = total + amountUsd;
  const t = (k: string) => (useTilt ? tilt(score.get(k)) : 1);

  const alloc = new Map<string, number>(keys.map((k) => [k, 0]));
  const gap = new Map(keys.map((k) => [k, Math.max(0, (targets[k] / 100) * newTotal - (value.get(k) ?? 0))]));

  // Phase 1: water-fill gaps, weighted by gap × tilt, capping each at its gap.
  let remaining = amountUsd;
  let open = keys.filter((k) => gap.get(k)! > 1e-9);
  for (let iter = 0; iter < keys.length + 1 && remaining > 1e-9 && open.length > 0; iter++) {
    const w = open.map((k) => (gap.get(k)! - alloc.get(k)!) * t(k));
    const sumW = w.reduce((a, b) => a + b, 0);
    if (sumW <= 0) break;
    let spent = 0;
    open.forEach((k, i) => {
      const room = gap.get(k)! - alloc.get(k)!;
      const give = Math.min(room, (remaining * w[i]) / sumW);
      alloc.set(k, alloc.get(k)! + give);
      spent += give;
    });
    remaining -= spent;
    open = open.filter((k) => gap.get(k)! - alloc.get(k)! > 1e-9);
  }

  // Phase 2: every target met — spread the rest by target weight × tilt.
  if (remaining > 1e-9) {
    const w = keys.map((k) => targets[k] * t(k));
    const sumW = w.reduce((a, b) => a + b, 0);
    keys.forEach((k, i) => alloc.set(k, alloc.get(k)! + (remaining * w[i]) / sumW));
  }

  // Round to cents; put any rounding remainder on the largest line.
  const lines = keys
    .map((k) => ({ key: k, amountUsd: Math.round(alloc.get(k)! * 100) / 100 }))
    .filter((l) => l.amountUsd > 0);
  const diff = Math.round((amountUsd - lines.reduce((a, l) => a + l.amountUsd, 0)) * 100) / 100;
  if (diff !== 0 && lines.length > 0) {
    const biggest = lines.reduce((a, b) => (b.amountUsd > a.amountUsd ? b : a));
    biggest.amountUsd = Math.round((biggest.amountUsd + diff) * 100) / 100;
  }

  return lines
    .map((l) => ({
      ...l,
      afterPct: (((value.get(l.key) ?? 0) + l.amountUsd) / newTotal) * 100,
      targetPct: targets[l.key],
      dipScore: score.get(l.key) ?? null,
    }))
    .sort((a, b) => b.amountUsd - a.amountUsd);
}
