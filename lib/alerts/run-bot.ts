import "server-only";
import { botWallet, loadBotSnapshot } from "@/lib/hyperliquid/load";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { sendToOwner } from "@/lib/telegram/api";
import { evaluateBot, type BotAlertState } from "./bot";
import { loadSettings } from "./store";

const DOC = "bot-alert-state";

/** Called every 5 minutes. It warns; it can't close a position. Always makes a sound. */
export async function runBotAlerts(now = Date.now()): Promise<number> {
  if (!botWallet()) return 0;
  const bot = await loadBotSnapshot();
  // An empty account that lost money today was wiped out, which is exactly when to speak up.
  if (!bot || (bot.accountUsd <= 0 && bot.positions.length === 0 && bot.performance.day.pnlUsd >= 0)) return 0;
  const [settings, prev] = await Promise.all([loadSettings(), readEncrypted<BotAlertState>(DOC)]);
  const { texts, state } = evaluateBot(bot, settings, prev ?? { sent: {} }, now);
  if (!texts.length) return 0;
  await sendToOwner(texts.join("\n\n"), { link: { text: "Open bot page", path: "/portfolio/bot" } });
  await writeEncrypted(DOC, state); // after sending, so a failed message is tried again
  return texts.length;
}
