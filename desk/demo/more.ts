import { DEFAULT_SETTINGS } from "@/lib/alerts/rules";
import type { DeskAlerts, DeskMarkets, DeskNewsPage } from "@/lib/desk/types";
import { buildNews } from "@/lib/desk/news";
import type { BotData } from "@/lib/hyperliquid/load";
import { performanceOf, tradeStats, tradesFrom, type Fill, type Performance, type Position } from "@/lib/hyperliquid/stats";
import type { Buy } from "@/lib/journal/journal";
import type { Market } from "@/lib/market/types";
import type { CashRow } from "@/lib/portfolio/cash-shared";
import { ASSETS, dice, type Prices } from "./prices";
import type { NewsItem } from "@/lib/news/rss";

/** The sample cash, journal, trading bot, alerts and markets. */

const DAY = 864e5;
const HOUR = 36e5;
type PricesOf = (market: Market, symbol: string) => Prices;

const AUD_USD = 0.66; // made up, like the rest

export const cashAccounts = (now: number): CashRow[] => [
  { id: "demo-1", bank: "Example Bank", name: "Everyday", type: "Everyday", currency: "USD", amount: 1350, note: "Bills and groceries", updatedAt: now - 3 * DAY, valueUsd: 1350 },
  { id: "demo-2", bank: "Example Bank", name: "Rainy day", type: "Savings", currency: "USD", amount: 3600, note: "Three months of rent", updatedAt: now - 3 * DAY, valueUsd: 3600 },
  { id: "demo-3", bank: "Sample Credit Union", name: "Travel", type: "Savings", currency: "AUD", amount: 2200, note: "", updatedAt: now - 12 * DAY, valueUsd: 2200 * AUD_USD },
];

/** Market, symbol, days ago, amount, why. */
const BUYS: [Market, string, number, number, string][] = [
  ["crypto", "ETH", 9, 0.4, "Adding a little at the first buying level."],
  ["stock", "MSFT", 16, 2, "Small size, adding over time."],
  ["crypto", "BTC", 48, 0.02, "Regular monthly buy."],
  ["stock", "VT", 75, 20, "Monthly savings go into the broad fund first."],
  ["crypto", "SOL", 120, 10, "Building this up to its target share."],
  ["stock", "JNJ", 150, 5, "Pays a dividend, and doesn't move much with my technology shares."],
  ["crypto", "BTC", 265, 0.04, "I add on a schedule, whatever the price."],
  ["crypto", "ETH", 330, 0.9, "First buy. Planning to hold for years."],
  ["stock", "NVDA", 380, 6, "Chips are needed whoever wins in AI."],
  ["crypto", "BTC", 410, 0.05, "First buy."],
];

/** Bought at what the sample charts say the price was that day, so the marks on the charts line up. */
export const journalBuys = (of: PricesOf, now: number): Buy[] =>
  BUYS.map(([market, symbol, daysAgo, qty, thesis], i) => {
    const { daily } = of(market, symbol);
    const bar = daily.findLast((c) => c.t * 1000 <= now - daysAgo * DAY)!;
    return { id: `demo-${i}`, date: new Date(bar.t * 1000).toISOString().slice(0, 10), market, symbol, qty, price: bar.c, fees: 0, currency: "USD", usdRate: 1, thesis, createdAt: bar.t * 1000 };
  });

// ---- the trading bot

const START_DAYS = 80;
const DEPOSIT = 2500;
const FEE = 0.00045;

interface Deal { coin: string; side: 1 | -1; size: number; from: number; to: number | null; entry: number; exit: number }

/** A bot that is right a little more often than not. Its trades follow the sample prices. */
function deals(of: PricesOf, now: number): Deal[] {
  const roll = dice("bot");
  const out: Deal[] = [];
  const coins = ["BTC", "ETH", "SOL"];
  for (let i = 0, ago = START_DAYS * 24 - 20; ago > 60; i++, ago -= 32 + Math.abs(roll()) * 26) {
    const coin = coins[i % 3];
    const from = now - ago * HOUR;
    const to = from + (6 + Math.abs(roll()) * 22) * HOUR;
    const [entry, exit] = [of("crypto", coin).at(from), of("crypto", coin).at(to)];
    const right = roll() > -0.35;
    out.push({ coin, side: (exit > entry) === right ? 1 : -1, size: Number(((700 + Math.abs(roll()) * 500) / entry).toPrecision(3)), from, to, entry, exit });
  }
  for (const [coin, side, hours, usd] of [["BTC", 1, 31, 1400], ["ETH", -1, 9, 600]] as const) {
    const p = of("crypto", coin);
    const from = now - hours * HOUR;
    out.push({ coin, side, size: Number((usd / p.at(from)).toPrecision(3)), from, to: null, entry: p.at(from), exit: p.at(now) });
  }
  return out;
}

export function botOf(of: PricesOf, now: number): { data: BotData; worthAt: (t: number) => number } {
  const all = deals(of, now);
  const started = now - START_DAYS * DAY;
  const profitAt = (t: number) =>
    all.reduce((n, d) => {
      if (d.from > t) return n;
      const done = d.to != null && d.to <= t;
      const price = done ? d.exit : of("crypto", d.coin).at(t);
      return n + d.side * d.size * (price - d.entry) - FEE * d.size * (d.entry + (done ? d.exit : 0));
    }, 0);
  const worthAt = (t: number) => (t < started ? 0 : DEPOSIT + profitAt(t));

  const fills: Fill[] = all.flatMap((d, i) => {
    const long = d.side > 0;
    const word = long ? "Long" : "Short";
    const one = { coin: d.coin, size: d.size };
    return [
      { ...one, id: `${i}a`, buy: long, price: d.entry, before: 0, time: d.from, action: `Open ${word}`, closedPnlUsd: 0, feeUsd: FEE * d.size * d.entry },
      ...(d.to == null ? [] : [{ ...one, id: `${i}b`, buy: !long, price: d.exit, before: d.side * d.size, time: d.to, action: `Close ${word}`, closedPnlUsd: d.side * d.size * (d.exit - d.entry), feeUsd: FEE * d.size * d.exit }]),
    ];
  }).sort((a, b) => b.time - a.time);

  const period = (days: number, points: number): Performance => {
    const first = now - days * DAY;
    const times = Array.from({ length: points }, (_, i) => first + ((now - first) * i) / (points - 1));
    const value = times.map((t): [number, number] => [t, worthAt(t)]);
    const pnl = times.map((t): [number, number] => [t, profitAt(t) - profitAt(first)]);
    return { value, pnl, pnlUsd: pnl[pnl.length - 1][1], volumeUsd: fills.filter((f) => f.time >= first).reduce((n, f) => n + f.price * f.size, 0), ...performanceOf(value, pnl) };
  };
  const positions: Position[] = all.filter((d) => d.to == null).map((d) => {
    const leverage = 2;
    const pnlUsd = d.side * d.size * (d.exit - d.entry);
    return {
      coin: d.coin, side: d.side > 0 ? "long" : "short", size: d.size, entryUsd: d.entry, markUsd: d.exit, valueUsd: d.size * d.exit, pnlUsd, leverage,
      roePct: (pnlUsd / ((d.size * d.entry) / leverage)) * 100, liquidationUsd: d.side > 0 ? d.entry * 0.52 : d.entry * 1.47, fundingUsd: d.side * -0.18,
    };
  });
  const trades = tradesFrom(fills);
  const btc = of("crypto", "BTC").at(now);
  return {
    worthAt,
    data: {
      label: "Sample bot", addressEnd: "demo", accountUsd: worthAt(now),
      performance: { day: period(1, 25), week: period(7, 43), month: period(30, 61), allTime: period(START_DAYS, 81) },
      positions, fills: fills.slice(0, 30), trades: trades.slice(0, 30), stats: tradeStats(trades), fundingUsd: -1.12, truncated: false, unused: false,
      orders: [{ id: "demo", coin: "BTC", buy: false, size: positions[0].size, priceUsd: Math.round(btc * 0.94), type: "Stop Market", reduceOnly: true, placedAt: now - 31 * HOUR }],
    },
  };
}

// ---- alerts, markets and news

/** Levels a little away from today's prices, whatever they are. */
const near = (price: number, by: number) => Number((price * by).toPrecision(2));

export const alertsOf = (last: (market: Market, symbol: string) => { price: number }, now: number): DeskAlerts => ({
  telegram: true,
  settings: {
    ...DEFAULT_SETTINGS,
    levels: [
      { id: "demo-1", market: "stock", symbol: "MSFT", direction: "below", price: near(last("stock", "MSFT").price, 0.93) },
      { id: "demo-2", market: "crypto", symbol: "BTC", direction: "below", price: near(last("crypto", "BTC").price, 0.9) },
      { id: "demo-3", market: "crypto", symbol: "SOL", direction: "above", price: near(last("crypto", "SOL").price, 0.97), firedAt: now - 2 * DAY },
    ],
  },
});

export function groupsOf(last: (market: Market, symbol: string) => { price: number; pct: number }): DeskMarkets["groups"] {
  const group = (market: Market, title: string, pick: (name: string) => boolean) => ({
    market, title,
    items: ASSETS.filter((a) => a.market === market && a.symbol !== "USDC" && pick(a.name)).map((a) => ({ symbol: a.symbol, name: a.name, priceUsd: last(market, a.symbol).price, changePct: last(market, a.symbol).pct })),
  });
  const fund = (name: string) => name.endsWith("ETF");
  return [group("crypto", "Coins", () => true), group("stock", "ETFs", fund), group("stock", "Companies", (n) => !fund(n))];
}

export const newsPage = (stories: NewsItem[]): DeskNewsPage =>
  buildNews(stories, ASSETS.map(({ market, symbol }) => ({ market, symbol })));
