import { describe, expect, it } from "vitest";
import { insights } from "@/test/ai-fixtures";
import { loanPositions } from "@/lib/analysis/loans";
import type { Holding } from "@/lib/portfolio/types";
import { cleanSettings, DEFAULT_SETTINGS, EMPTY_STATE, evaluateAlerts, parseLevel, type AlertInput } from "./rules";

const HOUR = 3_600_000;
const t0 = Date.parse("2026-12-15T00:00:00Z");
const btc = insights.radar[0];
const input = (over: Partial<AlertInput["insights"]> = {}, rest: Partial<AlertInput> = {}): AlertInput => ({
  insights: { radar: [], loans: [], sourcesFailing: [], schwabExpires: null, ...over },
  stablePrices: {}, levelPrices: {}, spend: { month: "2026-12", usd: 0, budget: 40 }, ...rest,
});
const scored = (score: number) => input({ radar: [{ ...btc, score, change7dPct: 0 }] });
const run = (i: AlertInput, state = EMPTY_STATE, now = t0, s = DEFAULT_SETTINGS) => evaluateAlerts(i, s, state, now);

describe("buy zone", () => {
  it("fires on entry, then stays quiet while the score hovers around 70", () => {
    let r = run(scored(72));
    expect(r.alerts.map((a) => a.key)).toEqual(["zone:BTC"]);
    for (const [i, score] of [69, 71, 65, 73].entries()) {
      r = run(scored(score), r.state, t0 + (i + 1) * HOUR);
      expect(r.alerts).toEqual([]);
    }
  });

  it("re-arms after really leaving, but respects the 3-day cooldown", () => {
    const a = run(scored(72));
    const left = run(scored(50), a.state, t0 + HOUR);
    expect(run(scored(75), left.state, t0 + 2 * HOUR).alerts).toEqual([]);
    expect(run(scored(75), left.state, t0 + 73 * HOUR).alerts).toHaveLength(1);
  });
});

it("big dip uses a tighter limit for BTC/ETH and repeats at most weekly", () => {
  const i = input({ radar: [{ ...btc, score: 10, change7dPct: -12 }, { ...btc, key: "ARB", score: 10, change7dPct: -12 }] });
  const r = run(i);
  expect(r.alerts.map((a) => a.key)).toEqual(["dip:BTC"]);
  expect(run(i, r.state, t0 + 24 * HOUR).alerts).toEqual([]);
  expect(run(i, r.state, t0 + 169 * HOUR).alerts).toHaveLength(1);
});

describe("loans", () => {
  const h = (kind: Holding["kind"], value: number, protocol = "Aave"): Holding => ({
    id: "", symbol: "X", name: "", chain: "base", walletLabel: "w", kind, protocol, quantity: 1, price: 1, value, change24hAbs: null, change24hPct: null,
  });
  it("matches debt with collateral in the same protocol only", () => {
    const [l, ...rest] = loanPositions([h("deposit", 1000), h("loan", -700), h("deposit", 9999, "Other"), h("reward", 500)]);
    expect(rest).toEqual([]);
    expect(l.ltvPct).toBeCloseTo(70);
  });
  it("fires urgently above the limit and not below it", () => {
    const at = (debt: number) => run(input({ loans: loanPositions([h("deposit", 1000), h("loan", -debt)]) })).alerts;
    expect(at(700)).toMatchObject([{ urgent: true }]);
    expect(at(600)).toEqual([]);
  });
});

it("depeg ignores normal wobble and junk prices", () => {
  const r = run(input({}, { stablePrices: { USDC: 0.995, USDT: 0.97, FAKE: 0.0001 } }));
  expect(r.alerts.map((a) => a.key)).toEqual(["depeg:USDT"]);
});

it("price levels fire in the right direction, once", () => {
  const below = parseLevel({ symbol: "btc", market: "crypto", direction: "below", price: "40000" }, "a")!;
  const above = parseLevel({ symbol: "BTC", market: "crypto", direction: "above", price: "60000" }, "b")!;
  const s = { ...DEFAULT_SETTINGS, levels: [below, above] };
  const at = (p: number) => run(input({}, { levelPrices: { "crypto:BTC": p } }), EMPTY_STATE, t0, s).firedLevels;
  expect(at(50000)).toEqual([]);
  expect(at(39999)).toEqual(["a"]);
  expect(at(60000)).toEqual(["b"]);
  expect(run(input({}, { levelPrices: { "crypto:BTC": 1 } }), EMPTY_STATE, t0, { ...s, levels: [{ ...below, firedAt: 1 }] }).alerts).toEqual([]);
});

it("housekeeping waits for repeated failures and warns about spend once a month", () => {
  const i = input({ sourcesFailing: ["Main"] }, { spend: { month: "2026-12", usd: 33, budget: 40 } });
  let r = run(i);
  expect(r.alerts.map((a) => a.key)).toEqual(["spend:2026-12"]);
  for (let n = 2; n <= 5; n++) r = run(i, r.state, t0 + n * HOUR);
  expect(r.alerts).toEqual([]);
  expect(run(input(), r.state, t0 + 6 * HOUR).state.failing).toEqual({}); // recovered
  expect(run(i, r.state, t0 + 6 * HOUR).alerts.map((a) => a.key)).toEqual(["source:Main"]);
});

it("switched-off alerts stay silent", () => {
  const off = { ...DEFAULT_SETTINGS, buyZone: false, bigDip: false, depeg: false };
  const i = input({ radar: [{ ...btc, score: 90, change7dPct: -50 }] }, { stablePrices: { USDT: 0.9 } });
  expect(run(i, EMPTY_STATE, t0, off).alerts).toEqual([]);
});

it("cleans bad settings and rejects bad levels", () => {
  expect(cleanSettings(null)).toEqual(DEFAULT_SETTINGS);
  expect(cleanSettings({ majorsDipPct: "0", loanLtvPct: "abc", depegBelow: "", buyZone: false })).toEqual({ ...DEFAULT_SETTINGS, buyZone: false });
  const ok = { symbol: "BTC", market: "crypto", direction: "below", price: "1" };
  for (const bad of [{ symbol: "%zz" }, { symbol: "../x" }, { market: "fx" }, { direction: "near" }, { price: "-1" }, { price: "x" }]) {
    expect(parseLevel({ ...ok, ...bad }, "i")).toBeNull();
  }
});

it("reminds about the weekly Schwab login before and after it runs out", () => {
  const at = (hours: number, failing: string[] = []) => input({ schwabExpires: t0 + hours * HOUR, sourcesFailing: failing });
  expect(run(at(48)).alerts).toEqual([]);
  const soon = run(at(20));
  expect(soon.alerts.map((a) => a.key)).toEqual(["schwab:soon"]);
  expect(run(at(10), soon.state, t0 + HOUR).alerts).toEqual([]);
  const gone = run(at(-1, ["Schwab"]), soon.state);
  expect(gone.alerts.map((a) => a.key)).toEqual(["schwab:expired"]);
  expect(gone.state.failing).toEqual({});
});
