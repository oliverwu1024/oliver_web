import { FLAG_TEXT, LABEL_TEXT, type RadarResult } from "@/lib/analysis/radar";
import type { DeskDip } from "./types";

export const toDip = (r: RadarResult): DeskDip => ({
  score: r.score,
  zone: LABEL_TEXT[r.label],
  notes: r.flags.map((f) => FLAG_TEXT[f]),
  rsiDaily: r.rsiDaily,
  rsiWeekly: r.rsiWeekly,
  vs200Pct: r.vsSma200Pct,
  fromHighPct: r.drawdown1yPct,
  levels: r.levels.map((l) => ({ priceUsd: l.price, awayPct: l.distancePct, why: l.sources.join(", ") })),
});
