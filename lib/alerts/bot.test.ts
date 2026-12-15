import { describe, expect, it } from "vitest";
import type { BotSnapshot } from "@/lib/hyperliquid/load";
import type { Performance, Position } from "@/lib/hyperliquid/stats";
import { evaluateBot, type BotAlertState } from "./bot";
import { DEFAULT_SETTINGS } from "./rules";

const HOUR = 3_600_000;
const perf = (returnPct: number | null): Performance => ({ value: [], pnl: [], pnlUsd: (returnPct ?? 0) * 10, volumeUsd: 0, returnPct, maxDrawdownPct: null });
const bot = (dayPct: number | null, positions: Partial<Position>[] = []): BotSnapshot => ({
  label: "tradebot", accountUsd: 1000, performance: { day: perf(dayPct), week: perf(0), month: perf(0), allTime: perf(0) },
  positions: positions.map((p) => ({ coin: "ETH", side: "long", size: 1, entryUsd: 100, markUsd: 100, valueUsd: 100, pnlUsd: 0, roePct: 0, leverage: 10, liquidationUsd: 50, fundingUsd: 0, ...p })),
});
const run = (b: BotSnapshot, state: BotAlertState = { sent: {} }, now = 0, s = DEFAULT_SETTINGS) => evaluateBot(b, s, state, now);

describe("bot loss", () => {
  it("speaks up at the limit, again when it gets worse, not in between", () => {
    expect(run(bot(-9.9)).texts).toEqual([]);
    const a = run(bot(-11));
    expect(a.texts[0]).toContain("down 11.00%");
    expect(run(bot(-14), a.state, HOUR).texts).toEqual([]);
    const b = run(bot(-21), a.state, 2 * HOUR);
    expect(b.texts).toHaveLength(1);
    expect(run(bot(-12), b.state, 3 * HOUR).texts).toEqual([]); // recovering
    expect(run(bot(-12), b.state, 27 * HOUR).texts).toHaveLength(1); // next day, still bad
  });
  it("ignores gains, an unfunded bot and a switched-off alert", () => {
    expect(run(bot(30)).texts).toEqual([]);
    expect(run(bot(null)).texts).toEqual([]);
    expect(run(bot(-50), undefined, 0, { ...DEFAULT_SETTINGS, botLoss: false }).texts).toEqual([]);
  });
});

describe("liquidation", () => {
  it("measures the room left for longs and shorts", () => {
    expect(run(bot(0, [{ liquidationUsd: 85 }])).texts).toEqual([]);
    expect(run(bot(0, [{ liquidationUsd: 92 }])).texts[0]).toContain("8.00% from liquidation");
    expect(run(bot(0, [{ side: "short", liquidationUsd: 108 }])).texts[0]).toContain("ETH short is 8.00%");
    expect(run(bot(0, [{ side: "short", liquidationUsd: 120 }, { liquidationUsd: null }])).texts).toEqual([]);
    expect(run(bot(0, [{ liquidationUsd: 101 }])).texts).toHaveLength(1); // already through it
  });
  it("warns again when it halves, then rests six hours", () => {
    const a = run(bot(0, [{ liquidationUsd: 92 }]));
    const b = run(bot(0, [{ liquidationUsd: 96 }]), a.state, HOUR);
    expect(b.texts).toHaveLength(1);
    expect(run(bot(0, [{ liquidationUsd: 97 }]), b.state, 2 * HOUR).texts).toEqual([]);
    expect(run(bot(0, [{ liquidationUsd: 97 }]), b.state, 8 * HOUR).texts).toHaveLength(1);
  });
});
