import { aiConfigured } from "@/lib/ai/client";
import { loadInsights } from "@/lib/analysis/load";
import { toDip } from "@/lib/desk/dip";
import { nameOf } from "@/lib/desk/names";
import { respond } from "@/lib/desk/respond";
import type { DeskRadar } from "@/lib/desk/types";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { BOT_SYMBOL } from "@/lib/portfolio/types";

export const maxDuration = 60;

export const GET = (req: Request) =>
  respond(async () => {
    const [d, fx] = await Promise.all([loadInsights(), getDisplayFx()]);
    return {
      currency: fx.currency,
      perUsd: fx.perUsd,
      scores: d.radar.map((r) => ({ ...toDip(r), market: r.market, symbol: r.key, name: nameOf(r.market, r.key, r.name), priceUsd: r.price, held: r.held, watched: r.watched })),
      unscored: d.radarErrors,
      positions: d.positions,
      targets: d.targets,
      risk: d.risk,
      totalUsd: d.totalUsd,
      cashUsd: d.cashUsd,
      debtUsd: d.debtUsd,
      vsPeakPct: d.netWorthVsPeakPct,
      hasBot: d.positions.some((p) => p.key === BOT_SYMBOL),
      notices: [
        ...(d.demo ? ["These are placeholder holdings until your wallets are set up."] : []),
        ...(d.sourcesFailing.length ? [`${d.sourcesFailing.join(", ")} didn't load, so these numbers are incomplete.`] : []),
      ],
      ai: aiConfigured(),
    } satisfies DeskRadar;
  }, req);
