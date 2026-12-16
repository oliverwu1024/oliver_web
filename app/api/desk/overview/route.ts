import { comingUp } from "@/lib/desk/coming";
import { buildOverview } from "@/lib/desk/overview";
import { NO_ORDER, type StockOrder } from "@/lib/desk/stock-order";
import { readEncrypted } from "@/lib/portfolio/secure-store";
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
    const [crypto, cash, fx, snapshots, brokerage, scheduled, order] = await Promise.all([
      getPortfolio("1d", { history: false }),
      getCash(),
      getDisplayFx(),
      loadSnapshots().catch(() => []),
      getBrokerage(),
      loadScheduled().catch(() => []),
      readEncrypted<StockOrder>("stock-order").catch(() => null),
    ]);
    const now = Date.now();
    return buildOverview({
      crypto, cash, brokerage, snapshots, order: order ?? NO_ORDER,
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
