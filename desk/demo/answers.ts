import type { StockInfo } from "@/app/portfolio/stocks/order-actions";
import { CASH_KEY, type AllocationPosition, type Targets } from "@/lib/analysis/allocation";
import { LABEL_TEXT, radar, type RadarResult } from "@/lib/analysis/radar";
import { riskReport } from "@/lib/analysis/risk";
import type { RadarRow } from "@/lib/analysis/load";
import { comingUp, nextBriefs } from "@/lib/desk/coming";
import { toDip } from "@/lib/desk/dip";
import { buildIdeas } from "@/lib/desk/ideas";
import { buildOverview } from "@/lib/desk/overview";
import type { DeskAsset, DeskBot, DeskBriefs, DeskCash, DeskChat, DeskChats, DeskCrypto, DeskJournal, DeskListDraft, DeskListRow, DeskMarkets, DeskRadar, DeskStocks, DeskStocksHistory } from "@/lib/desk/types";
import { coinOf, isStablecoin } from "@/lib/market/symbols";
import { technicals } from "@/lib/market/technicals";
import { isChartRange, isInterval, isMarket, RANGE_INTERVAL, rangeStart, type Market } from "@/lib/market/types";
import { localStamp, ORDER_TZ, zonedToUtc } from "@/lib/market/zoned";
import { BOT_SYMBOL, isRange, RANGE_DAYS, type Holding, type PositionKind } from "@/lib/portfolio/types";
import { cryptoTotals } from "@/lib/portfolio/totals";
import { costBasis } from "@/lib/journal/journal";
import type { Snapshot } from "@/lib/portfolio/snapshot-shared";
import type { Brokerage } from "@/lib/schwab/parse";
import { parseDraft, reservedUsd, sizeOrder, type OrderStatus } from "@/lib/schwab/order";
import { alertsOf, botOf, cashAccounts, groupsOf, journalBuys, newsPage } from "./more";
import { ASSETS, assetOf, hours, pricesOf, type Prices } from "./prices";
import { readMarket, type DemoMarket } from "./market";
import { answerTo, briefsFor, newsFor, storiesOf } from "./words";

/**
 * Everything the public demo shows. The portfolio is invented: what it holds, how
 * much, and every trade. Prices and headlines are real when the site has them, for a
 * fixed list of well-known names. The numbers worked out from them (dip scores,
 * buying levels, risk, the overview) come from the same code the real one uses.
 */

const DAY = 864e5;
const SIX_HOURS = DAY / 4;

/** Symbol, roughly how many dollars of it, and how many days ago it was bought on average. Shares follow from the price. */
const SHARES: [string, number, number][] = [["VT", 21_000, 420], ["VGT", 11_000, 300], ["MSFT", 5_500, 200], ["NVDA", 6_500, 380], ["JNJ", 4_500, 150]];
const COINS: { symbol: string; name: string; chain: string; wallet: string; kind: PositionKind; protocol?: string; qty: number; /** Compared with its coin. */ worth?: number }[] = [
  { symbol: "BTC", name: "Bitcoin", chain: "bitcoin", wallet: "Savings wallet", kind: "wallet", qty: 0.11 },
  { symbol: "ETH", name: "Ethereum", chain: "ethereum", wallet: "Everyday wallet", kind: "wallet", qty: 0.9 },
  { symbol: "wstETH", name: "Wrapped staked Ether", chain: "ethereum", wallet: "Everyday wallet", kind: "deposit", protocol: "Aave V3", qty: 1.2, worth: 1.21 },
  { symbol: "SOL", name: "Solana", chain: "solana", wallet: "Solana wallet", kind: "wallet", qty: 14 },
  { symbol: "SOL", name: "Solana", chain: "solana", wallet: "Solana wallet", kind: "staked", protocol: "Native staking", qty: 10 },
  { symbol: "USDC", name: "USD Coin", chain: "base", wallet: "Everyday wallet", kind: "wallet", qty: 3100 },
  { symbol: "USDC", name: "USD Coin", chain: "ethereum", wallet: "Everyday wallet", kind: "loan", protocol: "Aave V3", qty: 900 },
];
const BROKERAGE_CASH_USD = 1850;
const LIMIT_USD = 1000;
/** Orders on the Stocks page: shares, and how many days ago. The filled ones are in the journal too. */
const PLACED: [string, number, number, OrderStatus][] = [["JNJ", 2, 4, "working"], ["MSFT", 2, 16, "filled"], ["VT", 20, 75, "filled"]];
const WATCHING = ["crypto:LINK", "stock:UNP"];
const TARGETS: Targets = { VT: 32, VGT: 12, MSFT: 9, NVDA: 7, JNJ: 8, BTC: 12, ETH: 10, SOL: 4, [CASH_KEY]: 6 };
const id = (market: Market, symbol: string) => `${market}:${symbol}`;

function build(now: number, market: DemoMarket | null) {
  const accounts = cashAccounts(now);
  const BANK_USD = accounts.reduce((n, a) => n + a.valueUsd!, 0);
  const prices = new Map<string, Prices>(ASSETS.map((a) => [id(a.market, a.symbol), pricesOf(a, now, market?.bars.get(id(a.market, a.symbol)) ?? null)]));
  const stories = storiesOf(market?.news ?? [], now);
  const of = (market: Market, symbol: string) => prices.get(id(market, symbol))!;
  const last = (market: Market, symbol: string) => {
    const [before, today] = of(market, symbol).daily.slice(-2);
    return { price: today.c, pct: (today.c / before.c - 1) * 100 };
  };

  // Whole shares, so a round number of dollars at whatever today's price is.
  const held = SHARES.map(([symbol, usd, daysAgo]) => ({ symbol, qty: Math.max(1, Math.round(usd / last("stock", symbol).price)), avgUsd: of("stock", symbol).at(now - daysAgo * DAY) }));
  const brokerage: Brokerage = {
    positions: held.map(({ symbol, qty, avgUsd }) => {
      const a = assetOf("stock", symbol)!;
      const { price, pct } = last("stock", symbol);
      const valueUsd = price * qty;
      return { symbol, name: a.name, assetType: a.name.endsWith("ETF") ? "ETF" : "EQUITY", qty, avgUsd, valueUsd, dayChangeUsd: valueUsd - valueUsd / (1 + pct / 100), chartable: true };
    }),
    cashUsd: BROKERAGE_CASH_USD,
    totalUsd: 0,
  };
  brokerage.totalUsd = brokerage.cashUsd + brokerage.positions.reduce((n, p) => n + p.valueUsd, 0);

  const holdings: Holding[] = COINS.map((c, i) => {
    const { price, pct } = last("crypto", coinOf(c.symbol));
    const each = price * (c.worth ?? 1);
    const value = each * c.qty * (c.kind === "loan" ? -1 : 1);
    return {
      id: `demo-${i}`, symbol: c.symbol, name: c.name, chain: c.chain, walletLabel: c.wallet, kind: c.kind, protocol: c.protocol,
      quantity: c.qty, price: each, value, change24hPct: pct, change24hAbs: value - value / (1 + pct / 100),
    };
  });

  const bot = botOf(of, now);
  const today = bot.data.performance.day;
  holdings.push({
    id: "demo-bot", symbol: BOT_SYMBOL, name: "Trading bot account", chain: "hyperliquid", walletLabel: bot.data.label, kind: "deposit", protocol: "Hyperliquid",
    quantity: 1, price: bot.data.accountUsd, value: bot.data.accountUsd, change24hAbs: today.pnlUsd, change24hPct: today.returnPct,
  });

  // What the same portfolio was worth before, when there was a little less of everything.
  const hadAt = (t: number) => 1 - 0.28 * Math.min(1, (now - t) / (540 * DAY));
  const worth = (t: number) => {
    const had = hadAt(t);
    const crypto = COINS.reduce((n, c) => n + of("crypto", coinOf(c.symbol)).at(t) * (c.worth ?? 1) * c.qty * (c.kind === "loan" ? -1 : 1), 0) * had + bot.worthAt(t);
    const stocks = held.reduce((n, h) => n + of("stock", h.symbol).at(t) * h.qty, BROKERAGE_CASH_USD) * had;
    return { crypto, stocks, cash: BANK_USD * had };
  };
  const snapshots: Snapshot[] = [];
  const slot = Math.floor(now / SIX_HOURS) * SIX_HOURS;
  for (let t = slot - 540 * DAY; t < now - 60_000; t += now - t > 92 * DAY ? DAY : SIX_HOURS) {
    const w = worth(t);
    snapshots.push({ date: localStamp(t, "Australia/Melbourne").slice(0, 10), t, ...w, total: w.crypto + w.stocks + w.cash, partial: false, rates: { USD: 1 } });
  }

  // The next time the US market is open, or now.
  const sessions = Array.from({ length: 6 }, (_, i) => localStamp(now + i * DAY, ORDER_TZ).slice(0, 10))
    .filter((d) => ![0, 6].includes(new Date(`${d}T12:00Z`).getUTCDay()))
    .map((d) => ({ start: zonedToUtc(`${d}T09:30`, ORDER_TZ)!, end: zonedToUtc(`${d}T16:00`, ORDER_TZ)! }));
  const session = sessions.find((s) => s.end > now)!;
  const times = ([["Just after the open", session.start + 5 * 60_000], ["An hour after the open", session.start + 36e5], ["Before the close", session.end - 30 * 60_000]] as const)
    .filter(([, t]) => t > now + 120_000).map(([label, t]) => ({ label, t, stamp: localStamp(t, ORDER_TZ) }));

  const later = sessions.at(-1)!.start + 5 * 60_000;

  const overview = buildOverview({
    crypto: { holdings, history: [], range: "1m", sources: [], demo: false, updatedAt: now },
    cash: { accounts, totalUsd: BANK_USD, storage: null },
    brokerage: { data: brokerage, status: "ok", updatedAt: now, signInExpires: null },
    snapshots, currency: "USD", perUsd: 1,
    today: localStamp(now, "Australia/Melbourne").slice(0, 10), yesterday: localStamp(now - DAY, "Australia/Melbourne").slice(0, 10),
    coming: comingUp({ now, orders: [{ t: later, text: "Buy $100 of VT" }], signInExpires: null }),
    order: { etfs: ["VT", "VGT"], companies: ["MSFT", "NVDA", "JNJ"] },
  });

  const valueOf = (market: Market, symbol: string) => overview.rows.find((r) => r.id === id(market, symbol))?.value ?? 0;
  const scored: RadarRow[] = ASSETS.filter((a) => !isStablecoin(a.symbol)).map((a) => {
    const r: RadarResult = radar(of(a.market, a.symbol).daily)!;
    const valueUsd = valueOf(a.market, a.symbol);
    return { ...r, key: a.symbol, market: a.market, name: a.name, valueUsd, held: valueUsd > 0, watched: WATCHING.includes(id(a.market, a.symbol)) };
  }).sort((a, b) => b.score - a.score);

  const rows = scored.filter((r) => r.held || r.watched);

  const cashUsd = BANK_USD + BROKERAGE_CASH_USD + valueOf("crypto", "USDC");
  const positions: AllocationPosition[] = [...rows.filter((r) => r.held).map((r) => ({ key: r.key, valueUsd: r.valueUsd, dipScore: r.score })), { key: BOT_SYMBOL, valueUsd: bot.data.accountUsd }, { key: CASH_KEY, valueUsd: cashUsd }];
  const peak = Math.max(...snapshots.map((s) => s.total), overview.net);
  const radarPage: DeskRadar = {
    currency: "USD", perUsd: 1,
    scores: rows.map((r) => ({ ...toDip(r), market: r.market, symbol: r.key, name: r.name, priceUsd: r.price, held: r.held, watched: r.watched })),
    unscored: [], positions, targets: TARGETS,
    risk: riskReport(positions.filter((p) => p.key !== BOT_SYMBOL).map((p) => ({ key: p.key, valueUsd: p.valueUsd, daily: ASSETS.filter((a) => a.symbol === p.key).map((a) => of(a.market, a.symbol).daily)[0] })), 365, now),
    totalUsd: positions.reduce((n, p) => n + p.valueUsd, 0), cashUsd, debtUsd: holdings.reduce((n, h) => n + Math.min(h.value, 0), 0),
    vsPeakPct: (overview.net / peak - 1) * 100, hasBot: true, notices: [], ai: true,
  };

  // The Stocks page's chart: the same shares, a little fewer of them further back, on each trading day.
  const paidAll = held.reduce((n, h) => n + h.avgUsd * h.qty, 0);
  const stockDays: DeskStocksHistory = {
    currency: "USD", perUsd: 1,
    points: of("stock", "VT").daily.filter((c) => c.t * 1000 >= now - 400 * DAY).map((c, i, all) => {
      const end = i === all.length - 1 ? now : c.t * 1000 + DAY; // each day's close, and the last one is now
      return { date: new Date(c.t * 1000).toISOString().slice(0, 10), value: held.reduce((n, h) => n + of("stock", h.symbol).at(end) * h.qty, 0) * hadAt(end), cost: paidAll * hadAt(end) };
    }),
  };

  const stocks: DeskStocks = {
    currency: "USD", perUsd: 1, status: "ok", updatedAt: now, signInExpires: null, pasteToFinish: false,
    // No cash moved today in the demo, so the account moved only as much as its shares.
    account: { totalUsd: brokerage.totalUsd, cashUsd: BROKERAGE_CASH_USD, startUsd: brokerage.totalUsd - brokerage.positions.reduce((n, p) => n + p.dayChangeUsd!, 0) },
    positions: brokerage.positions.map((p) => {
      const { price, pct } = last("stock", p.symbol);
      const cost = p.avgUsd! * p.qty;
      return {
        symbol: p.symbol, name: p.name, chartable: true, etf: p.assetType === "ETF", qty: p.qty, price, lastUsd: price, lastAt: now, regularUsd: price,
        priceChange: price - price / (1 + pct / 100), priceChangePct: pct, value: p.valueUsd, dayChange: p.dayChangeUsd, dayChangePct: pct,
        cost, gain: p.valueUsd - cost, gainPct: (p.valueUsd / cost - 1) * 100,
      };
    }),
    order: overview.order, orders: PLACED.map(([symbol, shares, daysAgo, status], i) => {
      const bar = of("stock", symbol).daily.findLast((c) => c.t * 1000 <= now - daysAgo * DAY)!;
      const type = status === "working" ? "LIMIT" : "MARKET";
      const each = type === "LIMIT" ? Math.round(last("stock", symbol).price * 95) / 100 : bar.c;
      return {
        id: `demo-${i}`, schwabId: `demo-${i}`, symbol, type, duration: type === "LIMIT" ? "GTC" : "DAY", shares, amountUsd: shares * each, estPriceUsd: each, reason: "",
        placedAt: hours("stock", bar.t)[0] * 1000 + 5 * 60_000, status, filledShares: status === "filled" ? shares : 0, fillPriceUsd: status === "filled" ? each : null,
      };
    }),
    scheduled: [{ id: "demo", createdAt: now - 2 * DAY, draft: { symbol: "VT", type: "MARKET", by: "usd", size: 100, limitUsd: null, stopUsd: null, duration: "DAY", runAt: later, maxPriceUsd: null, reason: "" } }],
    buying: { enabled: true, watching: [], freeUsd: BROKERAGE_CASH_USD, limitUsd: LIMIT_USD, leftTodayUsd: LIMIT_USD, marketOpen: session.start <= now, times },
  };

  stocks.buying.freeUsd -= reservedUsd(stocks.orders); // promised to the order that is waiting

  const buys = journalBuys(of, now);
  const paid = Object.fromEntries(buys.map((b) => [id(b.market, b.symbol), last(b.market, b.symbol).price]));
  const journal: DeskJournal = { currency: "USD", perUsd: 1, buys, prices: paid, costs: costBasis(buys, paid), today: localStamp(now, "Australia/Melbourne").slice(0, 10) };
  const cash: DeskCash = { currency: "USD", perUsd: 1, accounts, totalUsd: BANK_USD, problem: null };
  const botPage: DeskBot = { currency: "USD", perUsd: 1, bot: bot.data };
  const markets: DeskMarkets = {
    watching: rows.filter((r) => r.watched).map((r) => ({ market: r.market, symbol: r.key, name: r.name, priceUsd: r.price, score: r.score, zone: LABEL_TEXT[r.label] })),
    groups: groupsOf(last),
  };

  return { journal, cash, botPage, markets, scored, now, of, last, brokerage, holdings, snapshots, overview, rows, radarPage, stocks, stockDays, stories, briefs: briefsFor(rows, overview, now) };
}

type World = ReturnType<typeof build>;
let world: World | null = null;
let market: Promise<DemoMarket | null> | null = null;
/** Where the public prices come from. The desk's source module passes its own, so nothing here sends a request. */
export type MarketLoader = () => Promise<unknown>;
const noMarket: MarketLoader = async () => null;

/** Made once and kept for a while, so every page agrees with the others. Real prices are asked for once a visit. */
const current = async (load: MarketLoader): Promise<World> => {
  if (world && Date.now() - world.now < 10 * 60_000) return world;
  market ??= load().then(readMarket);
  return (world = build(Date.now(), await market));
};

const missing = () => new Error("The demo only knows the names on its Markets page");

function asset(w: World, q: URLSearchParams): DeskAsset {
  const market = q.get("market");
  const symbol = (q.get("symbol") ?? "").toUpperCase();
  if (!isMarket(market) || !assetOf(market, symbol)) throw missing();
  const range = isChartRange(q.get("range")) ? (q.get("range") as DeskAsset["range"]) : "3m";
  const interval = isInterval(q.get("bars")) ? (q.get("bars") as DeskAsset["interval"]) : RANGE_INTERVAL[range];
  const p = w.of(market, symbol);
  const candles = p.bars(interval);
  const from = rangeStart(range, w.now);
  const shown = candles.filter((c) => from == null || c.t >= from);
  const price = p.daily[p.daily.length - 1].c;
  const r = w.scored.find((x) => x.market === market && x.key === symbol) ?? null;
  const t = technicals(p.daily, "1d");
  const bought = w.journal.costs.find((c) => c.id === id(market, symbol));
  return {
    market, symbol, range, interval, source: p.real ? "real daily prices" : "sample data", from, candles, priceUsd: price,
    rangePct: shown.length ? (price / shown[0].o - 1) * 100 : null,
    more: { vs50Pct: t?.vsSma50Pct ?? null, dailyMovePct: t?.atrPct ?? null, support: t?.support ?? null, resistance: t?.resistance ?? null },
    dip: r && toDip(r),
    journal: bought ? { qty: bought.qty, avgUsd: bought.avgUsd, buys: w.journal.buys.filter((b) => b.market === market && b.symbol === symbol).map((b) => Date.parse(b.date) / 1000) } : null,
    watched: WATCHING.includes(id(market, symbol)),
  };
}

function stock(w: World, symbol: string): StockInfo | { error: string } {
  const a = assetOf("stock", symbol);
  if (!a) return { error: `${missing().message}.` };
  const { price, pct } = w.last("stock", symbol);
  const p = w.brokerage.positions.find((x) => x.symbol === symbol);
  const r = w.scored.find((x) => x.key === symbol)!;
  return {
    symbol, name: a.name, priceUsd: price, changePct: pct, closes: [], dip: { score: r.score, label: r.label, flags: r.flags, levels: r.levels },
    held: p ? { shares: p.qty, avgUsd: p.avgUsd, valueUsd: p.valueUsd } : null,
    portfolioUsd: w.radarPage.totalUsd, targetPct: TARGETS[symbol] ?? null,
  };
}

function crypto(w: World, asked: string | null): DeskCrypto {
  const range = isRange(asked) ? asked : "1m";
  const first = w.now - RANGE_DAYS[range] * DAY;
  const history = w.snapshots.filter((s) => s.t >= first).map((s) => ({ t: s.t, v: s.crypto }));
  return { currency: "USD", updatedAt: w.now, holdings: w.holdings, history: [...history, { t: w.now, v: cryptoTotals(w.holdings).net }], range, notices: [] };
}

/** What the server would say to the same question, about the sample portfolio. */
export async function answer(key: string, load: MarketLoader = noMarket): Promise<unknown> {
  const w = await current(load);
  const [page, search] = key.split("?");
  const q = new URLSearchParams(search);
  switch (page) {
    case "overview": return w.overview;
    case "ideas": return buildIdeas(w.rows);
    case "radar": return w.radarPage;
    case "stocks": return w.stocks;
    case "stocks-history": return w.stockDays;
    case "asset": return asset(w, q);
    case "crypto": return crypto(w, q.get("range"));
    case "orders": return stock(w, q.get("symbol") ?? "");
    case "cash": return w.cash;
    case "journal": return w.journal;
    case "bot": return w.botPage;
    case "alerts": return alertsOf(w.last, w.now);
    case "markets": return w.markets;
    case "news": return q.has("all") ? newsPage(w.stories) : newsFor(w.stories, q.get("symbol"));
    case "chats": {
      const one = q.get("id");
      if (one) return { chat: demoChats.find((c) => c.id === one) ?? null, locked: false };
      return { chats: demoChats.map(({ id, title, createdAt, updatedAt }) => ({ id, title, createdAt, updatedAt, ordered: false, locked: false, expiresAt: createdAt + 12 * 3_600_000 })), keepHours: 12 } satisfies DeskChats;
    }
    case "briefs": {
      const one = q.get("id");
      if (one) {
        const found = w.briefs.find((b) => b.id === one);
        if (!found) throw new Error("That brief isn't in the demo");
        return found;
      }
      return {
        list: w.briefs.map(({ id, kind, createdAt, title }) => ({ id, kind, createdAt, title })), latest: w.briefs[0],
        spend: { usd: 12.4, budget: 40, calls: 41 }, next: nextBriefs(w.now), ai: true,
      } satisfies DeskBriefs;
    }
    default: throw new Error("This isn't part of the demo");
  }
}

/** The demo's chats, kept only in this tab: they go when the page reloads. */
const demoChats: DeskChat[] = [];

/** A pasted list of "TICKER dollars" lines, checked against the demo's prices. Null if it isn't one. */
export function demoList(text: string, priceOf: (symbol: string) => number | null): DeskListDraft | null {
  const lines = [...text.matchAll(/^\s*([A-Za-z][A-Za-z.]{0,6})\s+\$?(\d+(?:\.\d+)?)\s*$/gm)];
  if (lines.length < 2) return null;
  const rows: DeskListRow[] = lines.map(([, typed, amount]) => {
    const symbol = typed.toUpperCase();
    const usd = Number(amount);
    const price = priceOf(symbol);
    if (price == null) return { symbol, usd, problem: "The demo doesn't have this ticker, so it's left out" };
    const d = parseDraft({ symbol, type: "MARKET", by: "usd", size: amount }, null);
    if (typeof d === "string") return { symbol, usd, problem: d };
    const s = sizeOrder(d, price, price);
    return { symbol, usd, priceUsd: price, shares: s.shares, costUsd: s.amountUsd, toppedUp: s.toppedUp };
  });
  const rest = text.match(/rest[^\n]*\b([A-Z]{2,5})\b/m)?.[1];
  const totalUsd = rows.reduce((n, r) => n + (r.costUsd ?? 0), 0);
  const cash = 50;
  return {
    id: "demo-list", rows, rest: rest && priceOf(rest) != null ? { symbol: rest, estimateUsd: Math.max(0, Math.floor((cash - totalUsd) * 100) / 100) } : null,
    totalUsd: Math.round(totalUsd * 100) / 100, cashUsd: cash, freeUsd: cash, setAsideUsd: 0, startAt: Date.now(), startsNow: true, expires: Date.now() + 15 * 60_000, warnings: [],
  };
}

/** Changes: an order can be reviewed, and the rest politely does nothing. */
export async function pretend(path: string, body: unknown, load: MarketLoader = noMarket): Promise<unknown> {
  const w = await current(load);
  const b = (body ?? {}) as Record<string, unknown>;
  if (path === "orders" && b.do === "review") {
    const f = b.order as Record<string, string>;
    const stop = (message: string) => ({ step: "form", message });
    const runAt = f.when === "later" ? zonedToUtc(f.runAt.slice(0, 16), ORDER_TZ) : null;
    if (f.when === "later" && runAt == null) return stop("Pick a date and time.");
    if (runAt != null && runAt <= Date.now()) return stop("Pick a time in the future.");
    const draft = parseDraft(f, runAt);
    if (typeof draft === "string") return stop(draft);
    if (!assetOf("stock", draft.symbol)) return stop(`${missing().message}.`);
    const askUsd = w.last("stock", draft.symbol).price;
    const sized = sizeOrder(draft, askUsd);
    if (!(sized.shares > 0)) return stop("That's too little for even a small part of a share.");
    if (sized.amountUsd > LIMIT_USD) return stop(`That's over the limit of $${LIMIT_USD.toLocaleString("en-US")} per order.`);
    return { step: "review", ticket: { id: "demo", draft, ...sized, askUsd, expires: Date.now() + 90_000 }, notes: ["This is the demo. Going on from here won't send an order."] };
  }
  if (path === "orders") return { done: true, ok: true, message: "That's as far as the demo goes. No order was sent, because there is no account behind it." };
  if (path === "act/chat-delete") {
    const at = demoChats.findIndex((c) => c.id === b.id);
    if (at >= 0) demoChats.splice(at, 1);
    return { ok: true, message: "Deleted." };
  }
  if (path === "act/chat-send") {
    const question = String(b.question ?? "").trim();
    const reply = (await pretend("act/ask", { turns: [{ role: "user", text: question }] }, load)) as { ok: boolean; text?: string; message?: string; sources?: []; list?: DeskListDraft };
    if (!reply.ok) return reply;
    const now = Date.now();
    let chat = demoChats.find((c) => c.id === b.id);
    if (!chat) {
      chat = { id: `demo-${now}`, title: question.split("\n")[0].slice(0, 60), createdAt: now, updatedAt: now, ordered: false, turns: [] };
      demoChats.unshift(chat);
    }
    chat.turns.push({ role: "user", text: question }, { role: "assistant", text: reply.text ?? "", sources: reply.sources ?? [], list: reply.list ?? null });
    chat.updatedAt = now;
    return { ok: true, chat: structuredClone(chat) };
  }
  if (path === "act/ask") {
    const turns = (b.turns ?? []) as { text: string }[];
    const asked = turns.at(-1)?.text ?? "";
    const list = demoList(asked, (symbol) => (assetOf("stock", symbol) ? w.last("stock", symbol).price : null));
    if (list) return { ok: true, text: `In the demo I check lists against its own prices. **${list.rows.filter((r) => !r.problem).length} orders, about $${list.totalUsd.toFixed(2)}**${list.rest ? `, then the rest of the cash to ${list.rest.symbol}` : ""}. Tickers the demo doesn't have are left out. Confirm here sends nothing: there is no account behind it.`, sources: [], list };
    const text = answerTo(asked, w.radarPage, w.overview);
    return text ? { ok: true, text, sources: [] } : { ok: false, message: "Claude isn't connected to the demo. The three example questions have answers written in advance." };
  }
  if (path === "act/brief") return { ok: false, message: "Claude isn't connected to the demo, so it can't write a new one. The saved briefs show what they look like." };
  return { ok: false, message: "This is the demo, so nothing is saved." };
}
