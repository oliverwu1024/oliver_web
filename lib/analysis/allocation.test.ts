import { describe, expect, it } from "vitest";
import { drift, planDeploy, validateTargets } from "./allocation";

const sum = (xs: { amountUsd: number }[]) => Math.round(xs.reduce((a, x) => a + x.amountUsd, 0) * 100) / 100;

describe("validateTargets", () => {
  it("accepts targets summing to 100 and normalises keys", () => {
    const r = validateTargets({ btc: 60, ETH: "30", cash: 10 });
    expect(r).toEqual({ ok: true, targets: { BTC: 60, ETH: 30, CASH: 10 } });
  });

  it("allows an empty set (no targets yet) and drops zeros", () => {
    expect(validateTargets({})).toEqual({ ok: true, targets: {} });
    expect(validateTargets({ BTC: 100, ETH: 0 })).toEqual({ ok: true, targets: { BTC: 100 } });
  });

  it("rejects bad totals, ranges and keys", () => {
    expect(validateTargets({ BTC: 60, ETH: 30 }).ok).toBe(false);
    expect(validateTargets({ BTC: 120 }).ok).toBe(false);
    expect(validateTargets({ BTC: -5, ETH: 105 }).ok).toBe(false);
    expect(validateTargets({ "<script>": 100 }).ok).toBe(false);
    expect(validateTargets({ BTC: "abc" }).ok).toBe(false);
  });
});

describe("drift", () => {
  it("reports current vs target, including targets with no holding yet", () => {
    const rows = drift(
      [
        { key: "BTC", valueUsd: 700 },
        { key: "ETH", valueUsd: 300 },
      ],
      { BTC: 50, ETH: 30, SOL: 20 },
    );
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.BTC.driftPct).toBeCloseTo(20);
    expect(by.ETH.driftPct).toBeCloseTo(0);
    expect(by.SOL.currentPct).toBe(0);
    expect(by.SOL.driftPct).toBeCloseTo(-20);
  });

  it("untargeted holdings show with no target", () => {
    const rows = drift([{ key: "DOGE", valueUsd: 10 }], { BTC: 100 });
    expect(rows.find((r) => r.key === "DOGE")!.targetPct).toBeNull();
  });
});

describe("planDeploy", () => {
  const positions = [
    { key: "BTC", valueUsd: 6000, dipScore: 50 },
    { key: "ETH", valueUsd: 2000, dipScore: 50 },
    { key: "CASH", valueUsd: 2000 },
  ];
  const targets = { BTC: 50, ETH: 30, CASH: 20 };

  it("spends exactly the amount and never sells", () => {
    const plan = planDeploy(1000, positions, targets);
    expect(sum(plan)).toBe(1000);
    plan.forEach((l) => expect(l.amountUsd).toBeGreaterThan(0));
  });

  it("fills only underweight assets when the gap is bigger than the deposit", () => {
    // After +1000 (total 11000): BTC target 5500 (over), ETH target 3300 (gap 1300), CASH 2200 (gap 200)
    const plan = planDeploy(1000, positions, targets, { useTilt: false });
    expect(plan.find((l) => l.key === "BTC")).toBeUndefined();
    const eth = plan.find((l) => l.key === "ETH")!.amountUsd;
    const cash = plan.find((l) => l.key === "CASH")!.amountUsd;
    expect(eth / cash).toBeCloseTo(1300 / 200, 1);
  });

  it("tilts toward the deeper dip", () => {
    // C is over target, so the A/B gaps (1500 each) exceed the deposit and the tilt decides.
    const pos = [
      { key: "A", valueUsd: 0, dipScore: 90 },
      { key: "B", valueUsd: 0, dipScore: 10 },
      { key: "C", valueUsd: 4000 },
    ];
    const plan = planDeploy(1000, pos, { A: 30, B: 30, C: 40 });
    const a = plan.find((l) => l.key === "A")!.amountUsd;
    const b = plan.find((l) => l.key === "B")!.amountUsd;
    expect(a).toBeGreaterThan(b);
    expect(a / b).toBeCloseTo(1.4 / 0.6, 1);
  });

  it("never pushes an asset past its target while others are still under", () => {
    const pos = [
      { key: "A", valueUsd: 900, dipScore: 100 },
      { key: "B", valueUsd: 0, dipScore: 0 },
    ];
    // total after = 1100; A target 550 (already over), B target 550 → B gets everything up to its gap
    const plan = planDeploy(200, pos, { A: 50, B: 50 });
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ key: "B", amountUsd: 200 });
  });

  it("spreads surplus by target weight once every target is met", () => {
    const pos = [
      { key: "A", valueUsd: 500 },
      { key: "B", valueUsd: 500 },
    ];
    const plan = planDeploy(1000, pos, { A: 50, B: 50 });
    expect(plan.map((l) => l.amountUsd).sort()).toEqual([500, 500]);
  });

  it("returns nothing without targets or a positive amount", () => {
    expect(planDeploy(1000, positions, {})).toEqual([]);
    expect(planDeploy(0, positions, targets)).toEqual([]);
    expect(planDeploy(-5, positions, targets)).toEqual([]);
  });

  it("handles awkward amounts to the cent", () => {
    expect(sum(planDeploy(333.33, positions, targets))).toBe(333.33);
  });
});
