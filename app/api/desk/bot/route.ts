import { respond } from "@/lib/desk/respond";
import type { DeskBot } from "@/lib/desk/types";
import { loadBot } from "@/lib/hyperliquid/load";
import { getDisplayFx } from "@/lib/portfolio/fx";

export const maxDuration = 60;

export const GET = (req: Request) =>
  respond(async () => {
    const [bot, { currency, perUsd }] = await Promise.all([loadBot(), getDisplayFx()]);
    return { bot: bot && { ...bot, trades: bot.trades.slice(0, 100), fills: bot.fills.slice(0, 100) }, currency, perUsd } satisfies DeskBot;
  }, req);
