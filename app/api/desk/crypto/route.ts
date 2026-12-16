import { cryptoHistory } from "@/lib/desk/crypto-history";
import { respond } from "@/lib/desk/respond";
import type { DeskCrypto } from "@/lib/desk/types";
import { getPortfolio } from "@/lib/portfolio";
import { convertHoldings, getDisplayFx } from "@/lib/portfolio/fx";
import { loadSnapshots } from "@/lib/portfolio/snapshots";
import { olderCopies } from "@/lib/portfolio/totals";
import { isRange } from "@/lib/portfolio/types";

export const maxDuration = 60;

/** Every wallet and DeFi holding, with what it was all worth over ?range=. */
export const GET = (req: Request) =>
  respond(async () => {
    const asked = new URL(req.url).searchParams.get("range");
    const range = isRange(asked) ? asked : "1m";
    const [p, fx, snapshots] = await Promise.all([
      getPortfolio(range, { history: false }),
      getDisplayFx(),
      loadSnapshots().catch(() => []),
    ]);
    const failed = p.sources.filter((s) => !s.ok).map((s) => s.label);
    return {
      currency: fx.currency,
      updatedAt: p.updatedAt,
      range,
      holdings: convertHoldings(p.holdings, fx.perUsd),
      history: cryptoHistory(p, snapshots, fx.currency, fx.perUsd),
      notices: [
        ...(p.demo ? ["These are placeholder holdings until your wallets are set up."] : []),
        ...(failed.length ? [`${failed.join(", ")} didn't load, so the totals are too low for now.`] : []),
        ...olderCopies(p),
      ],
    } satisfies DeskCrypto;
  }, req);
