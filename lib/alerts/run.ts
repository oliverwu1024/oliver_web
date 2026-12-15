import "server-only";
import { loadInsights } from "@/lib/analysis/load";
import { spendStatus } from "@/lib/ai/usage-store";
import { getCandles } from "@/lib/market/candles";
import { getDailyCandles } from "@/lib/market/daily";
import type { Market } from "@/lib/market/types";
import { syncOrders } from "@/lib/schwab/orders";
import { sendToOwner } from "@/lib/telegram/api";
import { EMPTY_STATE, evaluateAlerts, type Alert, type AlertSettings, type AlertState } from "./rules";
import { loadSettings, loadState, saveSettings, saveState } from "./store";

/** Holdings change slowly and Zerion requests are scarce; prices below are live. */
const HOLDINGS_MAX_AGE = 2 * 60 * 60_000;

async function lastPrice(market: Market, symbol: string): Promise<number | null> {
  try {
    const { candles } = market === "crypto" ? await getCandles(market, symbol, "1h") : await getDailyCandles(market, symbol);
    return candles[candles.length - 1]?.c ?? null;
  } catch {
    return null;
  }
}

async function levelPrices(settings: AlertSettings): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const key of new Set(settings.levels.filter((l) => !l.firedAt).map((l) => `${l.market}:${l.symbol}`))) {
    const [market, symbol] = key.split(":") as [Market, string];
    const p = await lastPrice(market, symbol);
    if (p != null) out[key] = p;
  }
  return out;
}

const atNight = (now: Date) => {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", hour: "2-digit", hourCycle: "h23" }).format(now));
  return h >= 22 || h < 7;
};

async function check(settings: AlertSettings, prev: AlertState, now: Date) {
  const [insights, spend] = await Promise.all([loadInsights({ maxAgeMs: HOLDINGS_MAX_AGE }), spendStatus()]);
  const stablePrices: Record<string, number> = {};
  for (const s of insights.stables) {
    const p = (await lastPrice("crypto", s.symbol)) ?? s.price;
    if (p != null) stablePrices[s.symbol] = p;
  }
  return { demo: insights.demo, ...evaluateAlerts({ insights, stablePrices, levelPrices: await levelPrices(settings), spend }, settings, prev, now.getTime()) };
}

/** Everything that would be announced if nothing had been sent before. Sends and saves nothing: it is for comparing with the Rust server. */
export const wouldAlert = async (now = new Date()): Promise<Alert[]> => (await check(await loadSettings(), EMPTY_STATE, now)).alerts;

/** One hourly check. Everything new goes out as a single message; returns how many alerts it held. */
export async function runAlerts(now = new Date()): Promise<number> {
  await syncOrders().catch((e) => console.warn("[orders]", e)); // follow up on orders still waiting to fill
  const [settings, prev] = await Promise.all([loadSettings(), loadState()]);
  const { alerts, state, firedLevels, demo } = await check(settings, prev, now);

  if (alerts.length) {
    await sendToOwner(
      (demo ? "(Demo holdings)\n\n" : "") + alerts.map((a) => a.text).join("\n\n"),
      { silent: atNight(now) && !alerts.some((a) => a.urgent), link: { text: "Open radar", path: "/desk?page=radar" } },
    );
  }
  // Only after the message is out: if sending failed, the next check tries again.
  await saveState(state);
  if (firedLevels.length) {
    const current = await loadSettings(); // may have been edited meanwhile
    await saveSettings({
      ...current,
      levels: current.levels.map((l) => (firedLevels.includes(l.id) ? { ...l, firedAt: now.getTime() } : l)),
    });
  }
  return alerts.length;
}
