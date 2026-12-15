import { describe, expect, it } from "vitest";
import type { DeskScore } from "@/lib/desk/types";
import { mentioned } from "@/desk/pages/Briefs";
import { currentMix, scoreSentence } from "@/desk/pages/Radar";

const s = (name: string, score: number, away: number | null, symbol = name.slice(0, 3).toUpperCase()): DeskScore => ({
  market: "crypto", symbol, name, priceUsd: 1, held: true, watched: false, score, zone: "", notes: [], rsiDaily: null, rsiWeekly: null, vs200Pct: null, fromHighPct: null,
  levels: away == null ? [] : [{ priceUsd: 1, awayPct: -away, why: "" }],
});

describe("the radar headline", () => {
  it("counts strong zones and names the closest level", () => {
    expect(scoreSentence([s("Solana", 80, 6), s("Bitcoin", 75, 1.1), s("Cardano", 20, 0.1)])).toBe("Two assets are in a strong buy zone. Bitcoin is the closest to a buying level, and its first level is 1.1% away.");
    expect(scoreSentence([s("Bitcoin", 75, 1.1), s("Cardano", 20, 0.1)])).toBe("Bitcoin is in a strong buy zone. Its first level is 1.1% away.");
    expect(scoreSentence([s("Cardano", 20, 2)])).toMatch(/^No assets are .* Cardano is the closest/);
    expect(scoreSentence([s("Bitcoin", 90, null)])).toBe("Bitcoin is in a strong buy zone.");
    expect(scoreSentence([])).toBe("Nothing to score yet.");
  });
});

it("today's mix always adds up to 100", () => {
  for (const mix of [[33.3, 33.3, 33.4], [0.4, 0.4, 99.2], [12.5, 12.5, 12.5, 62.5], [100]]) {
    const t = currentMix(mix.map((currentPct, i) => ({ key: `A${i}`, currentPct })));
    expect(Object.values(t).reduce((a, b) => a + b, 0)).toBe(100);
  }
  expect(currentMix([])).toEqual({});
});

it("finds the assets a brief talks about, without matching parts of words", () => {
  const all = [s("Bitcoin", 80, 1, "BTC"), s("Solana", 80, 1, "SOL"), s("Coca-Cola", 20, 1, "KO"), s("Nothing", 1, null, "NVDA")];
  expect(mentioned("Bitcoin fell. KOSPI rose and SOLD out. NVDA too.", all).map((x) => x.symbol)).toEqual(["BTC"]);
  expect(mentioned("BTC, SOL and KO.", all).map((x) => x.symbol)).toEqual(["BTC", "SOL", "KO"]);
});
