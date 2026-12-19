import { loadWatchlist } from "@/lib/journal/store";
import { localStamp, ORDER_TZ } from "@/lib/market/zoned";
import { respond } from "@/lib/desk/respond";
import { NO_ORDER, type StockOrder } from "@/lib/desk/stock-order";
import type { DeskStocks } from "@/lib/desk/types";
import { readEncrypted } from "@/lib/portfolio/secure-store";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { nextSession } from "@/lib/schwab/checks";
import { callbackIsOurs } from "@/lib/schwab/oauth";
import { dailyLimitUsd, orderLimitUsd, reservedUsd, setAside, setAsideOn, spentToday } from "@/lib/schwab/order";
import { syncOrders } from "@/lib/schwab/orders";
import { ordersEnabled } from "@/lib/schwab/place";
import { positionRows, priceTimes } from "@/lib/schwab/positions";
import { loadScheduled } from "@/lib/schwab/scheduled-store";

export const maxDuration = 60;
const MINUTE = 60_000;

/** The Schwab account: positions, orders, and what the buy page needs to know. */
export const GET = (req: Request) =>
  respond(async () => {
    const [fx, b, orders, scheduled, watchlist, order] = await Promise.all([
      getDisplayFx(),
      getBrokerage(), syncOrders().catch(() => []), loadScheduled().catch(() => []), loadWatchlist().catch(() => []), readEncrypted<StockOrder>("stock-order").catch(() => null),
    ]);
    const now = Date.now();
    const live = b.status === "ok" && !!b.data;
    const [session, quotes] = await Promise.all([
      live ? nextSession(now).catch(() => null) : null,
      live ? priceTimes(b.data!.positions.filter((p) => p.chartable).map((p) => p.symbol)) : {},
    ]);
    const times = session
      ? [["Just after the open", session.start + 5 * MINUTE], ["An hour after the open", session.start + 60 * MINUTE], ["Before the close", session.end - 30 * MINUTE]] as const
      : [];
    return {
      currency: fx.currency,
      perUsd: fx.perUsd,
      status: b.status,
      updatedAt: b.updatedAt,
      signInExpires: b.signInExpires,
      pasteToFinish: !callbackIsOurs(),
      account: b.data && { totalUsd: b.data.totalUsd, cashUsd: b.data.cashUsd },
      positions: positionRows(b.data, quotes),
      order: order ?? NO_ORDER,
      orders: orders.slice(0, 30),
      scheduled,
      buying: {
        enabled: ordersEnabled(),
        watching: watchlist.filter((w) => w.market === "stock").map((w) => w.symbol),
        freeUsd: Math.max(0, (b.data?.cashUsd ?? 0) - reservedUsd(orders) - setAside(scheduled)),
        scheduledUsd: setAside(scheduled),
        limitUsd: orderLimitUsd(),
        leftTodayUsd: Math.max(0, dailyLimitUsd() - spentToday(orders, now) - setAsideOn(scheduled, now)),
        marketOpen: !!session && session.start <= now,
        times: times.filter(([, t]) => t > now + 2 * MINUTE).map(([label, t]) => ({ label, t, stamp: localStamp(t, ORDER_TZ) })),
      },
    } satisfies DeskStocks;
  }, req);
