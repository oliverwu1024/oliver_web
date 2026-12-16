import { BRIEF_META, BRIEF_SYSTEM, stockShareFor, TELEGRAM_MARK, type BriefKind } from "@/lib/ai/briefs-shared";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { planDeploy, type AllocationPosition, type Targets } from "@/lib/analysis/allocation";
import { radar } from "@/lib/analysis/radar";
import { riskReport } from "@/lib/analysis/risk";
import { cleanSettings } from "@/lib/alerts/rules";
import { nextBriefs } from "@/lib/desk/coming";
import { parseQuotes } from "@/lib/schwab/quotes";
import { ALIASES, STABLE_ALIASES, STABLECOINS } from "@/lib/market/symbols";
import { COIN_NAMES } from "@/lib/news/rss";
import { POPULAR } from "@/lib/market/popular-names";
import { costBasis, type Buy } from "@/lib/journal/journal";
import type { Candle } from "@/lib/market/types";
import { open, parseKey, seal } from "@/lib/portfolio/box.mjs";

/**
 * Recorded answers that the Rust server (server/) must reproduce. This side
 * fails if the TypeScript maths changes without the recording; the Rust tests
 * fail if Rust disagrees with it. After an intended change, run
 *   UPDATE_GOLDEN=1 npx vitest run test/golden.test.ts
 * and bring Rust along.
 */
const FILE = "server/fixtures/golden.json";
const DAY = 86_400;
const NOW = Date.UTC(2026, 11, 15, 10, 30);
const TEST_KEY = Buffer.alloc(32, 7).toString("base64"); // only ever used here

function series(seed: number, n: number, o: { price: number; swing: number; drift: number; weekdays?: boolean; flat?: boolean }): Candle[] {
  const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const digits = o.price < 1 ? 1e6 : 100;
  const cut = (v: number) => Math.round(v * digits) / digits;
  const out: Candle[] = [];
  let c = o.price;
  for (let t = Math.floor(NOW / 1000 / DAY) * DAY - (n - 1) * DAY; t * 1000 <= NOW; t += DAY) {
    if (o.weekdays && [0, 6].includes(new Date(t * 1000).getUTCDay())) continue;
    const open = c;
    // Long slow waves on top of the noise, so there are trends, dips and repeated levels.
    c = o.flat ? c : cut(Math.max(o.price / 20, c * (1 + o.drift + (r() - 0.5) * o.swing + Math.sin(out.length / 37) * o.swing * 0.12)));
    const h = o.flat ? c : cut(Math.max(open, c) * (1 + r() * o.swing * 0.4));
    const l = o.flat ? c : cut(Math.min(open, c) * (1 - r() * o.swing * 0.4));
    out.push({ t, o: open, h, l, c, v: o.flat ? 0 : Math.round(r() * 10_000 * (out.length > n - 8 ? 2.5 : 1)) });
  }
  return out;
}

const SERIES: Record<string, Candle[]> = {
  falling: series(11, 800, { price: 900, swing: 0.06, drift: -0.0022 }),
  rising: series(23, 700, { price: 100, swing: 0.02, drift: 0.0006, weekdays: true }),
  sideways: series(37, 500, { price: 40, swing: 0.05, drift: 0 }),
  tiny: series(41, 420, { price: 0.0031, swing: 0.12, drift: -0.001 }),
  crash: series(59, 260, { price: 60_000, swing: 0.05, drift: -0.004 }),
  young: series(61, 130, { price: 12, swing: 0.08, drift: 0.001 }),
  newborn: series(67, 45, { price: 5, swing: 0.1, drift: -0.003 }),
  flat: series(71, 90, { price: 1, swing: 0, drift: 0, flat: true }),
  hardly: series(73, 12, { price: 5, swing: 0.05, drift: 0 }),
};

const MIXES: { key: string; valueUsd: number; series?: string }[][] = [
  [{ key: "A", valueUsd: 5000, series: "falling" }, { key: "B", valueUsd: 8000, series: "rising" }, { key: "CASH", valueUsd: 3000 }, { key: "C", valueUsd: 1200, series: "sideways" }],
  [{ key: "A", valueUsd: 100, series: "falling" }, { key: "Y", valueUsd: 100, series: "young" }, { key: "Z", valueUsd: -40, series: "rising" }],
  [{ key: "N", valueUsd: 10, series: "hardly" }, { key: "A", valueUsd: 90, series: "crash" }],
  [{ key: "CASH", valueUsd: 500 }],
  ["falling", "rising", "sideways", "tiny", "crash", "young", "flat"].map((s, i) => ({ key: s, valueUsd: 1000 - i * 90, series: s })),
  [],
];

const HOLD: AllocationPosition[] = [{ key: "BTC", valueUsd: 4000, dipScore: 81 }, { key: "VOO", valueUsd: 5200, dipScore: 47 }, { key: "ETH", valueUsd: 900, dipScore: 12 }, { key: "CASH", valueUsd: 3000 }, { key: "DEBT", valueUsd: -50 }];
const PLANS: { amount: number; positions: AllocationPosition[]; targets: Targets; tilt: boolean }[] = [
  { amount: 1000, positions: HOLD, targets: { BTC: 40, VOO: 35, ETH: 15, CASH: 10 }, tilt: true },
  { amount: 1000, positions: HOLD, targets: { BTC: 40, VOO: 35, ETH: 15, CASH: 10 }, tilt: false },
  { amount: 33.34, positions: HOLD, targets: { BTC: 33.3, VOO: 33.3, NEW: 33.4 }, tilt: true },
  { amount: 250_000, positions: HOLD, targets: { VOO: 60, SOL: 0, BTC: 40 }, tilt: true },
  { amount: 0.01, positions: [], targets: { A: 50, B: 50 }, tilt: true },
  { amount: 100, positions: [], targets: { A: 33, B: 33, C: 34 }, tilt: true },
  { amount: 500, positions: HOLD, targets: { CASH: 20 }, tilt: true }, // already past its target
  { amount: 0, positions: HOLD, targets: { BTC: 100 }, tilt: true },
];

const buy = (market: "crypto" | "stock", symbol: string, qty: number, price: number, fees = 0, usdRate = 1) => ({ market, symbol, qty, price, fees, usdRate }) as Buy;
const JOURNALS: { buys: Buy[]; prices: Record<string, number> }[] = [
  { buys: [buy("crypto", "BTC", 0.01, 62_000, 1.2), buy("stock", "VOO", 1.5, 930, 3, 0.65), buy("crypto", "BTC", 0.02, 45_000)], prices: { "crypto:BTC": 44_655, "stock:VOO": 641.02 } },
  { buys: [buy("crypto", "ABC", 3, 2), buy("stock", "ABC", 1, 50)], prices: { "stock:ABC": 40 } },
  { buys: [], prices: {} },
];

const SECRET = '{"note":"déjà vu ₿ 🎈","n":1.5}';

// Around both daylight saving changes, a month's first day, a weekend and year's end.
const MOMENTS = ["2026-12-15T10:30:00Z", "2026-03-07T20:00:00Z", "2026-04-04T14:00:00Z", "2026-10-03T14:00:00Z", "2026-10-31T23:59:00Z", "2026-11-01T06:29:59Z", "2026-12-31T21:30:00Z", "2027-02-28T22:00:00Z"].map((t) => Date.parse(t));

const ALERTS: unknown[] = [null, {}, [], "x", { buyZone: false, majorsDipPct: 12.5, loanLtvPct: "70", depegBelow: 2, botLossPct: " ", botLiquidationPct: -3, levels: Array.from({ length: 25 }, (_, id) => ({ id })) }, { housekeeping: "no", othersDipPct: 90, levels: "x" }];

const QUOTES: unknown = {
  VOO: { quote: { lastPrice: 641.02, tradeTime: 1797330600000, netChange: -3.1 }, regular: { regularMarketLastPrice: 640.5, regularMarketTradeTime: 1797300000000 } },
  "BRK/B": { quote: { lastPrice: 500, tradeTime: 1797330600000 }, extended: { lastPrice: 503.5, tradeTime: 1797340000000 } },
  ODD: { quote: { lastPrice: 5, tradeTime: 10, netChange: 5 } }, // would put the last close at zero
  NONE: { quote: { lastPrice: 0, tradeTime: 1 } },
  TEXT: "nothing",
};

function record() {
  return {
    now: NOW,
    candles: SERIES,
    radar: Object.fromEntries(Object.entries(SERIES).map(([k, c]) => [k, radar(c)])),
    risk: MIXES.map((m) => ({ positions: m, report: riskReport(m.map((p) => ({ key: p.key, valueUsd: p.valueUsd, daily: p.series ? SERIES[p.series] : undefined })), 365, NOW) })),
    plans: PLANS.map((p) => ({ ...p, targets: Object.entries(p.targets), lines: planDeploy(p.amount, p.positions, p.targets, { useTilt: p.tilt }) })),
    briefs: MOMENTS.map((now) => ({ now, next: nextBriefs(now, 8) })),
    alerts: ALERTS.map((saved) => ({ saved, clean: cleanSettings(saved) })),
    quotes: { body: QUOTES, parsed: parseQuotes(QUOTES) },
    journals: JOURNALS.map((j) => ({ ...j, costs: costBasis(j.buys, j.prices) })),
  };
}

it("the TypeScript maths still gives the recorded answers", () => {
  const now = JSON.parse(JSON.stringify(record()));
  if (process.env.UPDATE_GOLDEN || !existsSync(FILE)) {
    writeFileSync(FILE, `${JSON.stringify({ ...now, box: { key: TEST_KEY, plain: SECRET, sealed: seal("v2", parseKey(TEST_KEY, "test"), SECRET) } })}\n`);
  }
  const saved = JSON.parse(readFileSync(FILE, "utf8"));
  expect(now).toEqual({ ...saved, box: undefined });
  expect(open(parseKey(saved.box.key, "test"), saved.box.sealed)).toBe(SECRET);
});

it("gives Rust the same names for things", () => {
  const all = { ...POPULAR, stablecoins: [...STABLECOINS], aliases: ALIASES, stableAliases: STABLE_ALIASES, inNews: COIN_NAMES };
  const names = "server/data/names.json";
  if (process.env.UPDATE_GOLDEN) writeFileSync(names, `${JSON.stringify(all, null, 1)}\n`);
  expect(JSON.parse(readFileSync(names, "utf8"))).toEqual(all);
});

it("gives Rust the same brief prompts", () => {
  const kinds = Object.fromEntries(Object.entries(BRIEF_META).map(([k, m]) => [k, { ...m, stockShare: stockShareFor(k as BriefKind) }]));
  const all = { system: BRIEF_SYSTEM, mark: TELEGRAM_MARK, kinds };
  const prompts = "server/data/briefs.json";
  if (process.env.UPDATE_GOLDEN) writeFileSync(prompts, `${JSON.stringify(all, null, 1)}\n`);
  expect(JSON.parse(readFileSync(prompts, "utf8"))).toEqual(all);
});

it("opens a box locked by Rust", () => {
  const { key, plain, sealed } = JSON.parse(readFileSync("server/fixtures/rust-box.json", "utf8"));
  expect(open(parseKey(key, "test"), sealed)).toBe(plain);
});
