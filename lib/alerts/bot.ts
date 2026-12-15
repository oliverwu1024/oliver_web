import type { BotSnapshot } from "@/lib/hyperliquid/load";
import { fmtMoney, fmtPct, fmtPrice } from "@/lib/portfolio/format";
import type { AlertSettings } from "./rules";

/** Trading bot alerts. Pure. Each danger is announced when it starts, again when it gets worse, and otherwise rests. */

export interface BotAlertState {
  /** Worst step already announced, per alert, and when. */
  sent: Record<string, { step: number; at: number }>;
}

const HOUR = 3_600_000;

export function evaluateBot(bot: BotSnapshot, settings: AlertSettings, prev: BotAlertState, now = Date.now()): { texts: string[]; state: BotAlertState } {
  const texts: string[] = [];
  const sent: BotAlertState["sent"] = {};
  for (const [k, v] of Object.entries(prev.sent)) if (now - v.at < 24 * HOUR) sent[k] = v;
  const raise = (key: string, step: number, restMs: number, text: string) => {
    const last = sent[key];
    if (last && step <= last.step && now - last.at < restMs) return;
    sent[key] = { step, at: now };
    texts.push(text);
  };

  const day = bot.performance.day;
  if (settings.botLoss && day.returnPct != null && day.returnPct <= -settings.botLossPct) {
    raise(
      "loss",
      Math.floor(-day.returnPct / settings.botLossPct),
      24 * HOUR,
      `🚨 **Your trading bot is down ${fmtPct(-day.returnPct)} in 24 hours** (${fmtMoney(day.pnlUsd)}). Account now ${fmtMoney(bot.accountUsd)}.`,
    );
  }

  if (settings.botLiquidation) {
    for (const p of bot.positions) {
      if (p.liquidationUsd == null || p.liquidationUsd <= 0 || p.markUsd <= 0) continue;
      // Past the liquidation price counts as zero distance, not as safe.
      const room = Math.max(0, ((p.side === "long" ? p.markUsd - p.liquidationUsd : p.liquidationUsd - p.markUsd) / p.markUsd) * 100);
      if (room > settings.botLiquidationPct) continue;
      raise(
        `liquidation:${p.coin}:${p.side}`,
        room <= settings.botLiquidationPct / 2 ? 2 : 1,
        6 * HOUR,
        `🚨 **Bot's ${p.coin} ${p.side} is ${fmtPct(room)} from liquidation.** Price ${fmtPrice(p.markUsd)}, liquidation ${fmtPrice(p.liquidationUsd)}, ${p.leverage}× on ${fmtMoney(p.valueUsd)}.`,
      );
    }
  }
  return { texts, state: { sent } };
}
