import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { evaluateBot, type BotAlertState } from "@/lib/alerts/bot";
import { cleanSettings, EMPTY_STATE, evaluateAlerts, type AlertInput } from "@/lib/alerts/rules";
import { loanPositions } from "@/lib/analysis/loans";
import type { RadarRow } from "@/lib/analysis/load";
import type { RadarFlag } from "@/lib/analysis/radar";
import type { BotSnapshot } from "@/lib/hyperliquid/load";
import type { Holding } from "@/lib/portfolio/types";
import { parseHistory } from "@/lib/schwab/parse";
import { splitMessage, toTelegramHtml } from "@/lib/telegram/format";

/**
 * Weeks of made-up hourly checks, each one starting from what the one before
 * left behind, recorded for the Rust server. Update with UPDATE_GOLDEN=1.
 */
const FILE = "server/fixtures/alerts.json";
const NOW = Date.UTC(2026, 11, 15, 10, 5);
const HOUR = 3_600_000;

const random = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const r = random(77);
const pick = <T,>(list: readonly T[]) => list[Math.floor(r() * list.length)];
const FLAGS: RadarFlag[] = ["downtrend", "capitulation-volume", "new-listing", "short-history"];

const SETTINGS = [
  null,
  { majorsDipPct: 5, othersDipPct: 5, loanLtvPct: 72.5, depegBelow: 0.95, botLossPct: 4, botLiquidationPct: 30, levels: [
    { id: "a", market: "crypto", symbol: "BTC", direction: "below", price: 40_000 }, { id: "b", market: "stock", symbol: "VOO", direction: "above", price: 0.5 },
    { id: "c", market: "crypto", symbol: "BTC", direction: "above", price: 1, firedAt: 5 }, { id: "d", market: "crypto", symbol: "GONE", direction: "above", price: 1 },
  ] },
  { buyZone: false, bigDip: false, loan: false, depeg: false, housekeeping: false, botLoss: false, botLiquidation: false },
];

function weeks(raw: unknown) {
  const settings = cleanSettings(raw);
  let state = EMPTY_STATE;
  const steps = [];
  for (let i = 0; i < 70; i++) {
    const now = NOW + i * HOUR * pick([1, 1, 5, 12]) + i * 6 * HOUR;
    const radar = [["BTC", "crypto"], ["DOGE", "crypto"], ["VOO", "stock"], ["BTC", "stock"]].map(([key, market]) => ({
      key, market, score: 50 + r() * 45, price: pick([64_123.456, 0.12345, 1.005, 88]), change7dPct: pick([null, -4.999, -12.345, -25, 3]),
      levels: r() > 0.5 ? [{ price: 50 + r(), distancePct: -r() * 30, sources: [] }] : [], flags: FLAGS.filter(() => r() > 0.7),
    })) as unknown as RadarRow[];
    const input: AlertInput = {
      insights: {
        radar,
        loans: [{ key: "Main:base:Aave", protocol: "Aave V3", debtUsd: 100, collateralUsd: 150, ltvPct: pick([null, 64.9, 72.5, 88.49]) }],
        sourcesFailing: [...(i % 20 > 8 ? ["Cold"] : []), ...(i % 30 > 15 ? ["Schwab"] : [])],
        schwabExpires: pick([null, now + 30 * HOUR, now + 5 * HOUR, now - HOUR]),
      },
      stablePrices: { USDC: pick([1, 0.98765, 0.94]), USDT: pick([0.1, 0.999]) },
      levelPrices: { ...(r() > 0.2 ? { "crypto:BTC": pick([39_999, 41_000]) } : {}), "stock:VOO": pick([0.4, 0.5]) },
      spend: { month: i < 40 ? "2026-12" : "2027-01", usd: pick([3, 48, 59.999]), budget: pick([60, 60, 0, 12.5]) },
    };
    const want = evaluateAlerts(input, settings, state, now);
    steps.push({ now, input, want });
    state = want.state;
  }
  return { settings: raw, steps };
}

function bot(raw: unknown) {
  const settings = cleanSettings(raw);
  let state: BotAlertState = { sent: {} };
  const steps = [];
  for (let i = 0; i < 80; i++) {
    const now = NOW + i * HOUR * 1.5;
    const day = { returnPct: pick([null, 3, -4, -9.99, -10, -23.456]), pnlUsd: -123.455 * r() };
    const positions = [["ETH", "long"], ["BTC", "short"], ["ODD", "long"]].map(([coin, side]) => ({
      coin, side, size: 1, entryUsd: 100, markUsd: pick([100, 100, 0, 0.5]), valueUsd: 1234.565, pnlUsd: 0, roePct: 0, leverage: pick([3, 10, 2.5]), liquidationUsd: pick([null, 0, 97, 104, 85, 120]), fundingUsd: 0,
    }));
    const snapshot = { label: "tradebot", accountUsd: 1000.005 * r(), performance: { day }, positions } as unknown as BotSnapshot;
    const want = evaluateBot(snapshot, settings, state, now);
    steps.push({ now, accountUsd: snapshot.accountUsd, day, positions, want });
    state = want.state;
  }
  return { settings: raw, steps };
}

const hold = (walletLabel: string, kind: Holding["kind"], value: number, protocol?: string): Holding => ({ id: "x", symbol: "X", name: "X", chain: "base", walletLabel, kind, protocol, quantity: 1, price: 1, value, change24hAbs: null, change24hPct: null });
const HOLDINGS = [hold("A", "deposit", 200, "Aave"), hold("A", "loan", -120, "Aave"), hold("A", "reward", 900, "Aave"), hold("B", "loan", -50, "Aave"), hold("B", "loan", -9, "Morpho"), hold("B", "deposit", 10, "Aave"), hold("C", "loan", -80, "Aave"), hold("C", "wallet", 500, "Aave"), hold("C", "loan", -80)];

const MESSAGES = [
  "# Big **news** today\n- one\n  * two\nplain - dash", "**bold** and `code` and [a link](https://x.test/a?b=1&c=2) <script>\"hi\"</script> & more", "## \n**\n****\n`\n[x](javascript:alert(1)) [y](http://z.test)", "🎯 **BTC** (−12.30%)\n⚠️ careful", "** not bold\nnor this **", "",
];
const LONG = ["", "\n\n", "short\nlines\n", "x".repeat(45), `${"word ".repeat(7)}\n\n${"y".repeat(12)}\nend`, `a\n${"z".repeat(20)}\nb`, "🎈".repeat(25)];

const bar = (day: number, o: object = {}) => ({ datetime: Date.UTC(2026, 11, day, 6), open: 1, high: 3, low: 0.5, close: 2, volume: 10, ...o });
const HISTORIES: unknown[] = [{ candles: [bar(2), bar(1, { volume: undefined }), bar(2, { close: 2.5, datetime: Date.UTC(2026, 11, 2, 21) })] }, { candles: [] }, {}, { candles: [bar(1), bar(2, { low: "1" })] }];
const tried = (body: unknown) => { try { return parseHistory(body); } catch { return null; } };

it("the TypeScript alerts still say the recorded things", () => {
  const now = JSON.parse(JSON.stringify({
    alerts: SETTINGS.map(weeks),
    bot: SETTINGS.map(bot),
    loans: { holdings: HOLDINGS, want: loanPositions(HOLDINGS) },
    messages: MESSAGES.map((m) => [m, toTelegramHtml(m)]),
    parts: LONG.map((m) => [m, splitMessage(m, 20)]),
    histories: HISTORIES.map((body) => ({ body, want: tried(body) })),
  }));
  if (process.env.UPDATE_GOLDEN || !existsSync(FILE)) writeFileSync(FILE, `${JSON.stringify(now)}\n`);
  expect(now).toEqual(JSON.parse(readFileSync(FILE, "utf8")));
  // The recording is only worth something if every kind of alert is in it.
  const keys = now.alerts.flatMap((a: { steps: { want: { alerts: { key: string }[] } }[] }) => a.steps.flatMap((s) => s.want.alerts.map((x) => x.key.split(":")[0])));
  expect([...new Set(keys)].sort()).toEqual(["depeg", "dip", "level", "loan", "schwab", "source", "spend", "zone"]);
  expect(now.bot[0].steps.filter((s: { want: { texts: string[] } }) => s.want.texts.length).length).toBeGreaterThan(5);
});
