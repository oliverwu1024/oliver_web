import type { RadarRow } from "@/lib/analysis/load";
import { LABEL_TEXT } from "@/lib/analysis/radar";
import { fmtPrice } from "@/lib/portfolio/format";
import { nameOf } from "./names";
import type { DeskIdea } from "./types";

/** The best-scoring assets, each with one plain sentence. */
export function buildIdeas(rows: RadarRow[], count = 3): DeskIdea[] {
  return rows.slice(0, count).map((r) => {
    const level = r.levels[0];
    const where = level ? `First buying level ${fmtPrice(level.price)}, ${Math.abs(level.distancePct).toFixed(1)}% below.` : "No clear buying level below the price.";
    return {
      market: r.market, symbol: r.key, name: nameOf(r.market, r.key, r.name), score: r.score, zone: LABEL_TEXT[r.label],
      text: r.flags.includes("downtrend") ? `${where} Still falling, so go in steps.` : where,
    };
  });
}
