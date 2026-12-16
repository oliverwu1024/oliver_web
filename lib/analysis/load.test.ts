import { beforeEach, expect, it, vi } from "vitest";

const holding = (symbol: string, value: number, price: number) => ({
  id: "", symbol, name: symbol, chain: "x", walletLabel: "w", kind: "wallet", quantity: 1, price, value, change24hAbs: null, change24hPct: null,
});
const stock = (symbol: string, valueUsd: number, chartable = true) => ({ symbol, name: `${symbol} Inc`, assetType: "EQUITY", qty: 1, avgUsd: 1, valueUsd, dayChangeUsd: 0, chartable });
let brokerage: object;
let extra: object[] = [];
let targets: Record<string, number> = {};
let watch: object[] = [];
let order: object | null = null;
const candles = vi.fn();
vi.mock("@/lib/portfolio", () => ({
  getPortfolio: async () => ({ holdings: [holding("BTC", 1000, 100), holding("COIN", 50, 100), ...extra], sources: [], demo: false }),
}));
vi.mock("@/lib/portfolio/cached", () => ({ getCachedPortfolio: vi.fn() }));
vi.mock("@/lib/portfolio/secure-store", () => ({ readEncrypted: async () => order }));
vi.mock("@/lib/portfolio/cash", () => ({ getCash: async () => ({ totalUsd: 200 }) }));
vi.mock("@/lib/portfolio/snapshots", () => ({ loadSnapshots: async () => [] }));
vi.mock("@/lib/journal/store", () => ({ loadWatchlist: async () => watch }));
vi.mock("./targets-store", () => ({ loadTargets: async () => targets }));
vi.mock("@/lib/schwab/brokerage", () => ({
  getBrokerage: async () => brokerage, brokerageStale: (b: { status: string }) => b.status === "expired",
}));
vi.mock("@/lib/market/daily", () => ({
  getDailyCandles: async (market: string, symbol: string) => {
    candles(`${market}:${symbol}`);
    return { candles: Array.from({ length: 60 }, (_, i) => ({ t: i * 86400, o: 100, h: 101, l: 99, c: 100 + (i % 3), v: 1 })), source: "" };
  },
}));
const { loadInsights } = await import("./load");

const asked = () => candles.mock.calls.map((c) => c[0]).sort();

beforeEach(() => {
  candles.mockReset();
  targets = {};
  extra = [];
  watch = [];
  order = null;
  brokerage = { data: { positions: [stock("VOO", 2000), stock("COIN", 300), stock("BOND 5%", 100, false)], cashUsd: 400, totalUsd: 2800 }, status: "ok", signInExpires: 9 };
});

it("adds stocks and brokerage cash, and keeps a stock apart from a coin with the same ticker", async () => {
  const d = await loadInsights();
  expect(Object.fromEntries(d.positions.map((p) => [p.key, p.valueUsd]))).toEqual({ BTC: 1000, COIN: 50, VOO: 2000, "COIN-STOCK": 300, "BOND 5%": 100, CASH: 600 });
  expect(d.totalUsd).toBe(4050);
  expect(asked()).toEqual(["crypto:AVAX", "crypto:BTC", "crypto:COIN", "crypto:ETH", "crypto:HYPE", "crypto:SOL", "stock:COIN", "stock:VOO"]);
  expect(d.radar.find((r) => r.key === "HYPE")).toMatchObject({ held: false, watched: true });
  expect(d.radar.filter((r) => r.key === "COIN").map((r) => [r.market, r.valueUsd]).sort()).toEqual([["crypto", 50], ["stock", 300]]);
});

it("scores a held, watched stock once and treats a targeted watched ticker as the stock", async () => {
  targets = { NVDA: 50, VOO: 50 };
  watch = [{ market: "stock", symbol: "VOO" }, { market: "stock", symbol: "NVDA" }];
  const d = await loadInsights();
  expect(asked().filter((a) => /VOO|NVDA/.test(a))).toEqual(["stock:NVDA", "stock:VOO"]);
  expect(d.radar.find((r) => r.key === "VOO")).toMatchObject({ held: true, watched: true, valueUsd: 2000 });
});

it("counts margin as debt and flags stale positions", async () => {
  brokerage = { data: { positions: [stock("VOO", 2000)], cashUsd: -500, totalUsd: 1500 }, status: "expired", signInExpires: 0 };
  const d = await loadInsights();
  expect(d).toMatchObject({ debtUsd: -500, cashUsd: 200, sourcesFailing: ["Schwab"] });
});

it("counts the trading bot's balance without pricing it, scoring it or calling it safe", async () => {
  extra = [{ ...holding("BOT", 500, 500), kind: "deposit", protocol: "Hyperliquid" }];
  const d = await loadInsights();
  expect(d.positions.find((p) => p.key === "BOT")).toMatchObject({ valueUsd: 500, dipScore: null });
  expect(d.totalUsd).toBe(4550);
  expect(asked().join()).not.toContain("BOT");
  expect(d.risk.perAsset.map((p) => p.key)).not.toContain("BOT");
});

it("counts every stock however little, but not dust coins", async () => {
  brokerage = { data: { positions: [stock("TINY", 3), stock("VOO", 2000)], cashUsd: 0, totalUsd: 2003 }, status: "ok", signInExpires: 9 };
  extra = [holding("JUNK", 3, 1)];
  const d = await loadInsights();
  expect(asked()).toContain("stock:TINY");
  expect(asked().join()).not.toContain("JUNK");
  expect(d.radar.find((r) => r.key === "TINY")).toMatchObject({ held: true, market: "stock" });
});

it("still knows a stock by its target after it was sold", async () => {
  targets = { QQQ: 40, SOLDCO: 30, LINK: 30 };
  order = { companies: ["SOLDCO"], etfs: [] };
  await loadInsights();
  expect(asked().filter((a) => /QQQ|SOLDCO|LINK/.test(a))).toEqual(["crypto:LINK", "stock:QQQ", "stock:SOLDCO"]);
});
