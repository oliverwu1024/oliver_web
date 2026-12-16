import { comingUp } from "@/lib/desk/coming";
import { buildOverview } from "@/lib/desk/overview";
import { respond } from "@/lib/desk/respond";
import { getPortfolio } from "@/lib/portfolio";
import { getCash } from "@/lib/portfolio/cash";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { loadSnapshots, melbourneDate } from "@/lib/portfolio/snapshots";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { describeDraft, loadScheduled } from "@/lib/schwab/scheduled-store";

export const maxDuration = 60;

export const GET = (req: Request) =>
  respond(async () => {
    const [crypto, cash, fx, snapshots, brokerage, scheduled] = await Promise.all([
      getPortfolio("1d", { history: false }),
      getCash(),
      getDisplayFx(),
      loadSnapshots().catch(() => []),
      getBrokerage(),
      loadScheduled().catch(() => []),
    ]);
    const now = Date.now();
    return buildOverview({
      crypto, cash, brokerage, snapshots,
      currency: fx.currency,
      perUsd: fx.perUsd,
      today: melbourneDate(new Date(now)),
      yesterday: melbourneDate(new Date(now - 864e5)),
      coming: comingUp({
        now,
        orders: scheduled.map((s) => ({ t: s.draft.runAt, text: `Buy ${describeDraft(s.draft)}` })),
        signInExpires: brokerage.signInExpires,
      }),
    });
  }, req);
