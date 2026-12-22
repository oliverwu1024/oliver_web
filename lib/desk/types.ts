import type { StockOrder } from "./stock-order";
import type { AlertSettings } from "@/lib/alerts/rules";
import type { BotData } from "@/lib/hyperliquid/load";
import type { Buy, CostRow } from "@/lib/journal/journal";
import type { CashRow } from "@/lib/portfolio/cash-shared";
import type { Holding, Range, SeriesPoint } from "@/lib/portfolio/types";
import type { Brief } from "@/lib/ai/briefs-shared";
import type { AllocationPosition, Targets } from "@/lib/analysis/allocation";
import type { RiskReport } from "@/lib/analysis/risk";
import type { BuyLevel, RadarFlag, RadarLabel } from "@/lib/analysis/radar";
import type { Draft } from "@/lib/schwab/order";
import type { OrderRecord } from "@/lib/schwab/order";
import type { Scheduled } from "@/lib/schwab/scheduled-store";
import type { ChartRange, Candle, Interval, Market } from "@/lib/market/types";

/**
 * What the desk's pages receive. This is the contract between the React app in
 * /desk and whatever serves it (Next today, Rust later), so keep it plain JSON.
 * Amounts are in the display currency unless the name ends in Usd.
 */

export interface DeskPart {
  symbol: string;
  wallet: string;
  chain: string;
  kind: string;
  protocol?: string;
  qty: number;
  value: number;
}

export interface DeskRow {
  id: string;
  kind: "asset" | "cash" | "stables" | "bot" | "debt";
  name: string;
  value: number;
  /** Price move over the last day. Null when there is none to speak of, like cash. */
  move: number | null;
  movePct: number | null;
  /** Assets only. */
  market?: Market;
  symbol?: string;
  iconUrl?: string;
  /** False for options, bonds and the like. */
  chartable?: boolean;
  /** Stocks only. */
  etf?: boolean;
  /** Null when wrapped and staked versions are mixed, so one count would mislead. */
  qty?: number | null;
  avgUsd?: number | null;
  gain?: number | null;
  gainPct?: number | null;
  parts?: DeskPart[];
}

export interface DeskClass {
  key: "stocks" | "crypto" | "cash" | "bot";
  label: string;
  value: number;
  pct: number;
}

export interface DeskPoint {
  t: number;
  date: string;
  total: number;
  crypto: number;
  stocks: number;
  cash: number;
  partial: boolean;
}

export interface DeskCashAccount {
  id: string;
  name: string;
  currency: string;
  amount: number;
  value: number | null;
}

export interface DeskOverview {
  currency: string;
  updatedAt: number;
  demo: boolean;
  net: number;
  /** Price moves over the last day, all assets. */
  move: number;
  movePct: number | null;
  /** Names of the assets behind most of the move, if one or two explain it. */
  movers: string[];
  /** Change since an earlier day's snapshot, including money added or spent. */
  since: { label: string; change: number; pct: number | null; partial: boolean } | null;
  classes: DeskClass[];
  rows: DeskRow[];
  /** How the owner wants stocks and ETFs listed. */
  order: StockOrder;
  history: DeskPoint[];
  cash: DeskCashAccount[];
  /** Things that make the numbers incomplete, in plain words. */
  notices: string[];
  schwab: "off" | "disconnected" | "expired" | "error" | "ok";
  coming: DeskEvent[];
}

export interface DeskEvent {
  t: number;
  text: string;
  kind: "brief" | "order" | "signin";
}

export interface DeskDip {
  score: number;
  zone: string;
  notes: string[];
  rsiDaily: number | null;
  rsiWeekly: number | null;
  vs200Pct: number | null;
  fromHighPct: number | null;
  levels: { priceUsd: number; awayPct: number; why: string }[];
}

export interface DeskAsset {
  market: Market;
  symbol: string;
  range: ChartRange;
  interval: Interval;
  source: string;
  /** Unix seconds of the first bar in the chosen range; null shows everything. */
  from: number | null;
  candles: Candle[];
  priceUsd: number;
  rangePct: number | null;
  more: {
    vs50Pct: number | null;
    /** Average true range, as a share of the price. */
    dailyMovePct: number | null;
    support: number | null;
    resistance: number | null;
  };
  dip: DeskDip | null;
  /** From the buy journal. */
  journal: { qty: number; avgUsd: number; buys: number[] } | null;
  watched: boolean;
}

export interface DeskIdea {
  market: Market;
  symbol: string;
  name: string;
  score: number;
  zone: string;
  text: string;
}

export interface DeskNews {
  title: string;
  url: string;
  source: string;
  time: number;
  assets: string[];
}

/** The Stocks page's chart: the shares' value and their cost, by New York day, in US dollars. The last point is now. */
export interface DeskStocksHistory {
  currency: string;
  perUsd: number;
  points: { date: string; value: number; cost: number }[];
}

export interface DeskStocks {
  /** For showing account amounts. Everything below is in US dollars. */
  currency: string;
  perUsd: number;
  status: "off" | "disconnected" | "expired" | "error" | "ok";
  updatedAt: number | null;
  signInExpires: number | null;
  /** Schwab sends the browser to an address only the owner can copy back. */
  pasteToFinish: boolean;
  /** startUsd: the account's value at the last close, as Schwab counts it. */
  account: { totalUsd: number; cashUsd: number; startUsd?: number | null } | null;
  positions: PositionRow[];
  /** How the owner wants them listed. */
  order: StockOrder;
  orders: OrderRecord[];
  scheduled: Scheduled[];
  /** The order list from the AI chat being sent, or the last one, finished. */
  orderList?: DeskListRun | null;
  /** That list's own orders, as they went. */
  orderListOrders?: OrderRecord[];
  buying: {
    enabled: boolean;
    watching: string[];
    /** Cash not already promised to waiting or scheduled orders. */
    freeUsd: number;
    /** Roughly what the scheduled orders will need. */
    scheduledUsd?: number;
    limitUsd: number;
    leftTodayUsd: number;
    marketOpen: boolean;
    times: { label: string; t: number; /** Melbourne wall clock, as a date-time field wants it. */ stamp: string }[];
  };
}

/** A saved AI chat, as the side list shows it. */
export interface DeskChatLine {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** The owner confirmed an order list in it, so only the owner may delete it. */
  ordered: boolean;
  /** Some of its orders aren't done yet, so it can't be deleted. */
  locked: boolean;
  /** When it goes by itself. Null for one with orders. */
  expiresAt: number | null;
}

export interface DeskChats {
  chats: DeskChatLine[];
  keepHours: number;
}

export interface DeskChatTurn {
  role: "user" | "assistant";
  text: string;
  sources?: { title: string; url: string }[];
  list?: DeskListDraft | null;
}

export interface DeskChat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  ordered: boolean;
  turns: DeskChatTurn[];
}

/** One line of an order list as Claude checked it. A problem means it's left out. */
export interface DeskListRow {
  symbol: string;
  usd: number | null;
  priceUsd?: number;
  shares?: number;
  costUsd?: number;
  toppedUp?: boolean;
  problem?: string;
}

/** An order list checked in the AI chat, waiting for the owner's Confirm. */
export interface DeskListDraft {
  id: string;
  rows: DeskListRow[];
  rest: { symbol: string; estimateUsd: number | null } | null;
  totalUsd: number;
  cashUsd: number | null;
  freeUsd: number | null;
  setAsideUsd: number;
  startAt: number;
  startsNow: boolean;
  expires: number;
  warnings: string[];
}

export interface DeskListLine {
  symbol: string;
  usd: number;
  state: "waiting" | "sent" | "skipped";
  note?: string | null;
  orderId?: string | null;
}

/** A confirmed order list, as it is being sent. */
export interface DeskListRun {
  id: string;
  lines: DeskListLine[];
  restTo: string | null;
  rest?: DeskListLine | null;
  startAt: number;
  confirmedAt: number;
  lastSentAt?: number | null;
  finishedAt?: number | null;
}

export interface DeskScore extends DeskDip {
  market: Market;
  symbol: string;
  name: string;
  priceUsd: number;
  held: boolean;
  watched: boolean;
}

export interface DeskRadar {
  currency: string;
  perUsd: number;
  scores: DeskScore[];
  /** Assets that couldn't be scored, and why. */
  unscored: { key: string; message: string }[];
  positions: AllocationPosition[];
  targets: Targets;
  risk: RiskReport;
  totalUsd: number;
  cashUsd: number;
  debtUsd: number;
  /** Net worth against its highest saved day, %. */
  vsPeakPct: number | null;
  hasBot: boolean;
  notices: string[];
  /** Whether Claude is connected. */
  ai: boolean;
}

export type DeskBriefLine = Pick<Brief, "id" | "kind" | "createdAt" | "title">;

export interface DeskBriefs {
  list: DeskBriefLine[];
  latest: Brief | null;
  spend: { usd: number; budget: number; calls: number };
  next: DeskEvent[];
  ai: boolean;
}

export interface DeskStory extends DeskNews {
  topic: "crypto" | "markets";
  summary: string;
}

export interface DeskNewsPage {
  stories: DeskStory[];
  /** Assets with news, stocks first. */
  assets: string[];
}

export interface DeskJournal {
  currency: string;
  perUsd: number;
  buys: Buy[];
  costs: CostRow[];
  /** Latest USD price by asset id, like "crypto:BTC". */
  prices: Record<string, number>;
  today: string;
}

export interface DeskBot {
  currency: string;
  perUsd: number;
  /** Null when no bot wallet is set up. */
  bot: BotData | null;
}

export interface DeskAlerts {
  settings: AlertSettings;
  telegram: boolean;
}

export interface DeskCash {
  currency: string;
  perUsd: number;
  accounts: CashRow[];
  totalUsd: number;
  problem: string | null;
}

export interface DeskQuote {
  symbol: string;
  name: string;
  priceUsd: number | null;
  changePct: number | null;
}

export interface DeskMarkets {
  watching: { market: Market; symbol: string; name: string; priceUsd: number | null; score: number | null; zone: string | null }[];
  groups: { market: Market; title: string; items: DeskQuote[] }[];
}

export interface DeskCrypto {
  currency: string;
  updatedAt: number;
  holdings: Holding[];
  history: SeriesPoint[];
  range: Range;
  notices: string[];
}

/** Amounts in USD. null = Schwab didn't say. */
export interface PositionRow {
  symbol: string;
  name: string;
  chartable: boolean;
  etf: boolean;
  qty: number;
  price: number | null;
  lastUsd: number | null;
  lastAt: number | null;
  regularUsd: number | null;
  priceChange: number | null;
  priceChangePct: number | null;
  value: number;
  dayChange: number | null;
  dayChangePct: number | null;
  cost: number | null;
  gain: number | null;
  gainPct: number | null;
}

/** A buy the owner reviewed, kept on the server for a short time. The browser only holds its id. */
export interface Ticket {
  id: string;
  draft: Draft;
  shares: number;
  priceUsd: number;
  amountUsd: number;
  askUsd: number;
  expires: number;
}

export type ReviewState = { step: "form"; message?: string } | { step: "review"; ticket: Ticket; notes: string[] };
export type ConfirmState = { done: boolean; ok: boolean; message: string };

/** Everything the buy screen shows about a stock. */
export interface StockInfo {
  symbol: string;
  name: string;
  priceUsd: number;
  changePct: number | null;
  closes: number[];
  dip: { score: number; label: RadarLabel; flags: RadarFlag[]; levels: BuyLevel[] } | null;
  held: { shares: number; avgUsd: number | null; valueUsd: number } | null;
  portfolioUsd: number;
  targetPct: number | null;
}
