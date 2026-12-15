import { describe, expect, it, vi } from "vitest";
import { insights } from "@/test/ai-fixtures";
import type { Snapshot } from "@/lib/portfolio/snapshot-shared";
import { splitBriefText, stockShareFor, TELEGRAM_MARK, templateBrief } from "./briefs-shared";
import { shapeContext } from "./context";
import { costUsd, monthlyBudgetUsd, usageMonth } from "./pricing";

const DAY = 86_400_000;
const now = new Date("2026-12-15T00:00:00Z");
const snap = (daysAgo: number, total: number, partial = false): Snapshot => ({
  date: "", t: now.getTime() - daysAgo * DAY, crypto: total, cash: 0, stocks: null, total, partial, rates: {},
});

describe("pricing", () => {
  it("prices every kind of usage", () => {
    expect(costUsd({ input_tokens: 1e6 })).toBeCloseTo(4);
    expect(costUsd({ output_tokens: 1e6 })).toBeCloseTo(20);
    expect(costUsd({ cache_creation_input_tokens: 1e6, cache_read_input_tokens: 1e6 })).toBeCloseTo(5.2);
    expect(costUsd({ server_tool_use: { web_search_requests: 3 } })).toBeCloseTo(0.03);
    expect(costUsd(null)).toBe(0);
  });

  it("reads the cap, defaulting to $40 for unset or junk values", () => {
    for (const [v, want] of [["", 40], ["abc", 40], ["-5", 40], ["0", 0], ["12.5", 12.5]] as const) {
      vi.stubEnv("AI_MONTHLY_BUDGET_USD", v);
      expect(monthlyBudgetUsd()).toBe(want);
    }
  });

  it("rolls the month over in Melbourne time", () => {
    expect(usageMonth(new Date("2026-12-31T12:00:00Z"))).toBe("2026-12");
    expect(usageMonth(new Date("2026-12-31T14:00:00Z"))).toBe("2027-01");
  });
});

describe("shapeContext", () => {
  it("carries computed numbers through, rounded", () => {
    const c = shapeContext(insights, [], now);
    expect(c.radar[0]).toMatchObject({ asset: "BTC", priceUsd: 50000.12, dipScore: 79, rsiDaily: 28.4, zone: "Strong buy zone" });
    expect(c.allocation.find((a) => a.asset === "BTC")).toMatchObject({ weightPct: 60, targetPct: 50, driftPts: 10 });
  });

  it("measures change against the snapshot at least N days old and ignores partial ones", () => {
    const c = shapeContext(insights, [snap(8, 100), snap(1, 80), snap(0.5, 5, true), snap(0, 120)], now);
    expect(c.netWorth.change1dPct).toBe(50);
    expect(c.netWorth.change7dPct).toBe(20);
    expect(c.netWorth.change30dPct).toBeNull();
  });
});

it("connecting the brokerage doesn't count as a gain", () => {
  const withStocks = { ...snap(0, 1100), stocks: 1000 };
  expect(shapeContext(insights, [snap(1, 100), withStocks], now).netWorth.change1dPct).toBe(0);
  expect(shapeContext(insights, [{ ...snap(1, 1000), stocks: 900 }, withStocks], now).netWorth.change1dPct).toBe(10);
});

describe("brief text", () => {
  it("splits title, body and Telegram text and drops any preamble", () => {
    const b = splitBriefText(`Let me look.\n# BTC near support\n## Markets\n- up\n${TELEGRAM_MARK}\n📈 short`, "x");
    expect(b).toEqual({ title: "BTC near support", body: "## Markets\n- up", telegram: "📈 short" });
  });

  it("still yields a Telegram text when the marker is missing", () => {
    const b = splitBriefText("## Markets\n- **up**", "US close");
    expect(b.title).toBe("US close");
    expect(b.telegram).toContain("up");
    expect(b.telegram).not.toContain("*");
  });

  it("template brief reports the computed numbers", () => {
    const b = templateBrief("asia", shapeContext(insights, [], now), "no key");
    expect(b.mode).toBe("template");
    expect(b.body).toContain("$10,000");
    expect(b.body).toContain("score 79");
    expect(b.telegram).toContain("BTC (79)");
  });
});

describe("balance between stocks and crypto", () => {
  it("measures invested money, not cash or the trading bot", () => {
    const d = {
      ...insights,
      positions: [{ key: "BTC", valueUsd: 100 }, { key: "VOO", valueUsd: 300 }, { key: "CASH", valueUsd: 900 }, { key: "BOT", valueUsd: 500 }],
      stocks: [{ symbol: "VOO", qty: 1, avgUsd: 1, valueUsd: 300 }],
    };
    expect(shapeContext(d, [], now).investedMix).toEqual({ stocksPct: 75, cryptoPct: 25 });
    expect(shapeContext({ ...d, positions: [], stocks: null }, [], now).investedMix).toBeNull();
  });

  it("follows the split within limits, and stays on crypto at weekends", () => {
    expect(stockShareFor("us-close", { stocksPct: 60, cryptoPct: 40 })).toBe(0.6);
    expect(stockShareFor("asia", { stocksPct: 100, cryptoPct: 0 })).toBe(0.75);
    expect(stockShareFor("asia", { stocksPct: 0, cryptoPct: 100 })).toBe(0.25);
    expect(stockShareFor("weekend", { stocksPct: 100, cryptoPct: 0 })).toBeLessThan(0.2);
  });
});
