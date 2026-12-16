import { describe, expect, it } from "vitest";
import type { BrokerageState } from "@/lib/schwab/brokerage";
import type { Holding } from "@/lib/portfolio/types";
import { comingUp, nextBriefs } from "./coming";
import { buildOverview, topMovers, type OverviewInput } from "./overview";

const hold = (h: Partial<Holding> & { symbol: string; value: number }): Holding => ({
  id: h.symbol, name: h.symbol, chain: "ethereum", walletLabel: "Main", kind: "wallet", quantity: 1, price: 1, change24hAbs: 0, change24hPct: 0, ...h,
});
const schwab = (over: Partial<BrokerageState> = {}): BrokerageState => ({
  status: "ok", updatedAt: 1, signInExpires: null,
  data: {
    cashUsd: 100, totalUsd: 1100,
    positions: [{ symbol: "VOO", name: "Vanguard S&P 500", assetType: "ETF", qty: 2, avgUsd: 400, valueUsd: 1000, dayChangeUsd: -10, chartable: true }],
  },
  ...over,
});
const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({
  crypto: {
    holdings: [
      hold({ symbol: "ETH", name: "Ethereum", value: 900, quantity: 0.5, change24hAbs: -30 }),
      hold({ symbol: "wstETH", name: "Lido wstETH", value: 300, quantity: 0.1, change24hAbs: -10, kind: "staked" }),
      hold({ symbol: "USDC", value: 200, change24hAbs: 0.01 }),
      hold({ symbol: "DUST", value: 3, change24hAbs: 1 }),
      hold({ symbol: "BOT", name: "Trading bot account", value: 400, change24hAbs: 5 }),
      hold({ symbol: "USDC", value: -150, kind: "loan", change24hAbs: 0 }),
    ],
    history: [], range: "1d", sources: [{ label: "Main", ok: true }], demo: false, updatedAt: 5,
  },
  cash: { accounts: [{ id: "a", bank: "Bank", name: "Saver", type: "Savings", currency: "AUD", amount: 750, note: "", updatedAt: 0, valueUsd: 500 }], totalUsd: 500, storage: "redis" },
  brokerage: schwab(), snapshots: [], currency: "USD", perUsd: 1, today: "2026-12-15", yesterday: "2026-12-14", coming: [], order: { companies: [], etfs: [] },
  ...over,
});

describe("desk overview", () => {
  it("lists every dollar once: the lines add up to net worth", () => {
    const o = buildOverview(input());
    expect(o.net).toBeCloseTo(900 + 300 + 200 + 3 + 400 - 150 + 500 + 1100);
    expect(o.rows.reduce((a, r) => a + r.value, 0)).toBeCloseTo(o.net);
    expect(o.classes.reduce((a, c) => a + c.pct, 0)).toBeCloseTo(100);
  });

  it("converts everything to the display currency", () => {
    const usd = buildOverview(input());
    const aud = buildOverview(input({ currency: "AUD", perUsd: 1.5 }));
    expect(aud.net).toBeCloseTo(usd.net * 1.5);
    expect(aud.rows.reduce((a, r) => a + r.value, 0)).toBeCloseTo(aud.net);
    expect(aud.rows.find((r) => r.symbol === "VOO")).toMatchObject({ gain: 300, gainPct: 25, avgUsd: 400 });
    expect(aud.cash.find((c) => c.id === "schwab")).toMatchObject({ amount: 100, value: 150 });
  });

  it("groups staked and wrapped versions, without pretending their counts add up", () => {
    const eth = buildOverview(input()).rows.find((r) => r.symbol === "ETH")!;
    expect(eth).toMatchObject({ name: "Ethereum", value: 1200, move: -40, qty: null });
    expect(eth.movePct).toBeCloseTo((-40 / 1240) * 100);
    expect(eth.parts).toHaveLength(2);
  });

  it("keeps small holdings, stablecoins, the bot and loans on lines of their own", () => {
    const rows = buildOverview(input()).rows;
    expect(rows.map((r) => r.id)).toEqual(["crypto:ETH", "stock:VOO", "small", "cash", "crypto:USDC", "bot", "debt"]);
    expect(rows.find((r) => r.id === "crypto:USDC")).toMatchObject({ kind: "stables", symbol: "USDC" });
    expect(rows.find((r) => r.id === "debt")?.value).toBe(-150);
  });

  it("counts stock moves in the day's change", () => {
    expect(buildOverview(input()).move).toBeCloseTo(-30 - 10 + 1 + 5 + 0.01 - 10);
  });

  const snap = (date: string, total: number, stocks: number | null) => ({ date, t: 1, crypto: 0, cash: 0, stocks, total, partial: false, rates: {} });

  it("compares with the last earlier day, not with today's own snapshot", () => {
    const o = buildOverview(input({ snapshots: [snap("2026-12-14", 3000, 1000), snap("2026-12-15", 1, 1000)] }));
    expect(o.since).toMatchObject({ label: "yesterday", change: o.net - 3000 });
    expect(o.history[0]).toMatchObject({ total: 3000, stocks: 1000 });
  });

  it("doesn't call connecting Schwab a gain", () => {
    const o = buildOverview(input({ snapshots: [snap("2026-12-13", 2000, null)] }));
    expect(o.since).toMatchObject({ label: "2026-12-13", change: o.net - 1100 - 2000 });
  });

  it("says when numbers are incomplete", () => {
    const base = input();
    const o = buildOverview({ ...base, brokerage: schwab({ status: "expired" }), crypto: { ...base.crypto, sources: [{ label: "Ledger", ok: false }] } });
    expect(o.notices.join(" ")).toMatch(/Ledger.*Schwab sign-in/);
  });

  it("works with nothing connected", () => {
    const base = input();
    const o = buildOverview({ ...base, crypto: { ...base.crypto, holdings: [] }, cash: { accounts: [], totalUsd: 0, storage: null }, brokerage: { data: null, status: "off", updatedAt: null, signInExpires: null } });
    expect(o).toMatchObject({ net: 0, movePct: null, rows: [], classes: [], movers: [] });
  });
});

describe("top movers", () => {
  const r = (name: string, move: number | null) => ({ name, move });
  it("names one asset, two, or none when no one stands out", () => {
    expect(topMovers([r("A", -60), r("B", -10), r("C", 90)], -10)).toEqual(["A"]);
    expect(topMovers([r("A", -30), r("B", -25), r("C", -20), r("D", -15)], -90)).toEqual(["A", "B"]);
    expect(topMovers([r("A", 10), r("B", 10), r("C", 10), r("D", 10), r("E", 10)], 50)).toEqual([]);
    expect(topMovers([r("A", null)], 0)).toEqual([]);
  });
});

describe("coming up", () => {
  const tuesday = Date.UTC(2026, 11, 15, 10, 0); // 9 pm in Melbourne
  it("follows the worker's schedule", () => {
    expect(nextBriefs(tuesday).map((e) => [new Date(e.t).toISOString().slice(5, 16), e.text])).toEqual([
      ["12-15T13:30", "US pre-market brief"],
      ["12-15T21:30", "US close brief"],
      ["12-16T01:30", "Asia session brief"],
    ]);
  });
  it("puts orders in time order and warns before the Schwab sign-in ends", () => {
    const e = comingUp({ now: tuesday, orders: [{ t: tuesday + 4 * 36e5, text: "Buy $50.00 of VOO" }], signInExpires: tuesday + 2 * 864e5 });
    expect(e.map((x) => x.kind)).toEqual(["brief", "order", "brief", "brief", "signin"]);
    expect(comingUp({ now: tuesday, orders: [], signInExpires: tuesday + 6 * 864e5 }).some((x) => x.kind === "signin")).toBe(false);
  });
});
