import "server-only";
import { cachedFor } from "@/lib/market/cache";
import { getConfig } from "@/lib/portfolio/config";
import {
  fundingTotal, parseFills, parseOrders, parsePortfolio, parsePositions, tradesFrom, tradeStats,
  type Fill, type OpenOrder, type Performance, type Period, type Position, type Trade, type TradeStats,
} from "./stats";

/**
 * The trading bot's Hyperliquid account. Their info API is public and
 * read-only: it needs the wallet's address and no key, and can't trade.
 */

const MAX_FILLS = 2000; // the most userFills returns
const FUNDING_DAYS = 7;

export interface BotData {
  label: string;
  /** Last 4 characters, enough to recognise the wallet. */
  addressEnd: string;
  accountUsd: number;
  performance: Record<Period, Performance>;
  positions: Position[];
  orders: OpenOrder[];
  fills: Fill[];
  trades: Trade[];
  stats: TradeStats;
  fundingUsd: number;
  /** The account has more history than the fills we can read. */
  truncated: boolean;
  /** Nothing has ever happened on this account. */
  unused: boolean;
}

async function info(type: string, user: string, revalidate: number, extra: object = {}): Promise<unknown> {
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    body: JSON.stringify({ type, user, ...extra }),
    ...cachedFor(revalidate, { "content-type": "application/json" }), // the limit is per IP and shared on Vercel, so always cache
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 429) throw new Error("Hyperliquid is limiting requests, try again in a minute");
  if (!res.ok) throw new Error(`Hyperliquid responded ${res.status}`);
  return res.json();
}

/** The wallet to follow: the one labelled HYPERLIQUID_WALLET (default "tradebot") in EVM_WALLETS. */
export function botWallet(): { label: string; address: string } | null {
  const want = (process.env.HYPERLIQUID_WALLET?.trim() || "tradebot").toLowerCase();
  const w = getConfig().evmWallets.find((x) => x.label.toLowerCase() === want);
  return w && /^0x[0-9a-fA-F]{40}$/.test(w.address) ? w : null;
}

async function botUser(address: string): Promise<string> {
  // Bots often sign with an "API wallet", whose own account is always empty: follow it to the real one.
  const role = (await info("userRole", address, 86_400)) as { role?: string; data?: { user?: string } };
  return role.role === "agent" && role.data?.user ? role.data.user : address;
}

export interface BotSnapshot {
  label: string;
  accountUsd: number;
  performance: Record<Period, Performance>;
  positions: Position[];
}

/** Balance, profit and positions only: cheap enough to check every few minutes. */
export async function loadBotSnapshot(): Promise<BotSnapshot | null> {
  const wallet = botWallet();
  if (!wallet) return null;
  const user = await botUser(wallet.address);
  const [portfolio, state] = await Promise.all([info("portfolio", user, 60), info("clearinghouseState", user, 30)]);
  const performance = parsePortfolio(portfolio);
  return { label: wallet.label, accountUsd: performance.day.value.at(-1)?.[1] ?? 0, performance, positions: parsePositions(state) };
}

export async function loadBot(now = Date.now()): Promise<BotData | null> {
  const wallet = botWallet();
  if (!wallet) return null;
  const user = await botUser(wallet.address);

  // Rounded to the hour so the cached reply can be reused.
  const startTime = Math.floor(now / 3_600_000) * 3_600_000 - FUNDING_DAYS * 86_400_000;
  const [portfolio, state, rawFills, rawOrders, funding] = await Promise.all([
    info("portfolio", user, 60),
    info("clearinghouseState", user, 30),
    info("userFills", user, 60),
    info("frontendOpenOrders", user, 60),
    info("userFunding", user, 600, { startTime }),
  ]);
  const performance = parsePortfolio(portfolio);
  const positions = parsePositions(state);
  const fills = parseFills(rawFills);
  const trades = tradesFrom(fills);
  // Their own total. Spot and perps can list the same dollars twice, so adding them up would be wrong.
  const accountUsd = performance.day.value.at(-1)?.[1] ?? 0;
  return {
    label: wallet.label,
    addressEnd: user.slice(-4),
    accountUsd,
    performance,
    positions,
    orders: parseOrders(rawOrders),
    fills: fills.slice(0, 30),
    trades: trades.slice(0, 30),
    stats: tradeStats(trades),
    fundingUsd: fundingTotal(funding),
    truncated: fills.length >= MAX_FILLS,
    unused: accountUsd === 0 && fills.length === 0 && positions.length === 0 && performance.allTime.value.every(([, v]) => v === 0),
  };
}
