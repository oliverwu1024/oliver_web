import { respond } from "@/lib/desk/respond";
import type { DeskJournal } from "@/lib/desk/types";
import { costBasis } from "@/lib/journal/journal";
import { latestPrices, loadBuys } from "@/lib/journal/store";
import { getDisplayFx } from "@/lib/portfolio/fx";
import { melbourneDate } from "@/lib/portfolio/snapshots";

export const maxDuration = 60;

export const GET = (req: Request) =>
  respond(async () => {
    const [buys, { currency, perUsd }] = await Promise.all([loadBuys(), getDisplayFx()]);
    const prices = await latestPrices(buys);
    return { currency, perUsd, buys, prices, costs: costBasis(buys, prices), today: melbourneDate() } satisfies DeskJournal;
  }, req);
