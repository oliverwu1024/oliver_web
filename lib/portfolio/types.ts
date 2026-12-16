export type PositionKind =
  | "wallet"
  | "deposit"
  | "staked"
  | "locked"
  | "reward"
  | "loan";

export interface Holding {
  id: string;
  symbol: string;
  name: string;
  iconUrl?: string;
  chain: string; // e.g. "ethereum", "arbitrum", "solana", "bitcoin"
  walletLabel: string; // user-chosen label — never the address
  kind: PositionKind;
  protocol?: string; // DeFi protocol name for non-wallet positions
  quantity: number;
  price: number | null;
  /** USD value. Negative for debt (kind === "loan"). */
  value: number;
  change24hAbs: number | null;
  change24hPct: number | null;
}

export const RANGES = ["1d", "1w", "1m", "3m", "1y"] as const;
export type Range = (typeof RANGES)[number];
export const RANGE_DAYS: Record<Range, number> = { "1d": 1, "1w": 7, "1m": 30, "3m": 90, "1y": 365 };

export interface SeriesPoint {
  t: number; // unix ms
  v: number; // USD
}

export interface SourceStatus {
  label: string;
  ok: boolean;
  message?: string;
  /** Set when the source failed and this is an earlier copy: when that was taken, ms. */
  from?: number;
  /** Set when only the DeFi positions are from `from`, and the rest is current. */
  part?: "defi";
}

export interface Portfolio {
  holdings: Holding[];
  history: SeriesPoint[];
  range: Range;
  sources: SourceStatus[];
  demo: boolean;
  updatedAt: number;
}

export function isRange(v: unknown): v is Range {
  return typeof v === "string" && (RANGES as readonly string[]).includes(v);
}

/** The trading bot's exchange account appears as one holding under this symbol. It is a balance, not a coin: no chart, no dip score. */
export const BOT_SYMBOL = "BOT";
