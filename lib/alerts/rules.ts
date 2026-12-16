import type { InsightsData } from "@/lib/analysis/load";
import { FLAG_TEXT } from "@/lib/analysis/radar";
import { normalizeSymbol, type Market } from "@/lib/market/types";
import { fmtPct, fmtPrice } from "@/lib/portfolio/format";

/**
 * Alert rules. Pure: takes the current numbers, the settings and what has
 * already been sent, and returns new alerts plus the next state. Quiet by
 * design: an alert fires when something *starts*, then waits out a cooldown.
 */

export interface PriceLevel {
  id: string;
  market: Market;
  symbol: string;
  direction: "below" | "above";
  price: number;
  /** ms when it fired; a level fires once. */
  firedAt?: number;
}

export interface AlertSettings {
  buyZone: boolean;
  bigDip: boolean;
  /** 7-day fall that counts as a big dip, %. */
  majorsDipPct: number;
  othersDipPct: number;
  loan: boolean;
  loanLtvPct: number;
  depeg: boolean;
  depegBelow: number;
  housekeeping: boolean;
  /** Trading bot: loss over 24 hours, and distance to liquidation, both %. */
  botLoss: boolean;
  botLossPct: number;
  botLiquidation: boolean;
  botLiquidationPct: number;
  levels: PriceLevel[];
}

export const DEFAULT_SETTINGS: AlertSettings = {
  buyZone: true,
  bigDip: true,
  majorsDipPct: 10,
  othersDipPct: 20,
  loan: true,
  loanLtvPct: 65,
  depeg: true,
  depegBelow: 0.99,
  housekeeping: true,
  botLoss: true,
  botLossPct: 10,
  botLiquidation: true,
  botLiquidationPct: 10,
  levels: [],
};

export const MAX_LEVELS = 20;
/** Twelve Data's free plan allows 8 requests a minute. */
export const MAX_STOCK_LEVELS = 5;

export interface AlertState {
  /** Assets currently counted as inside the strong buy zone. */
  inZone: Record<string, boolean>;
  /** When each alert was last sent (ms). */
  sentAt: Record<string, number>;
  /** Consecutive failed checks per source. */
  failing: Record<string, number>;
}
export const EMPTY_STATE: AlertState = { inZone: {}, sentAt: {}, failing: {} };

export interface Alert {
  key: string;
  text: string;
  /** Worth acting on now, like a loan close to liquidation. */
  urgent: boolean;
}

export interface AlertInput {
  insights: Pick<InsightsData, "radar" | "loans" | "sourcesFailing" | "schwabExpires">;
  /** Live price per held stablecoin. */
  stablePrices: Record<string, number>;
  /** Live price per "market:SYMBOL" used by price levels. */
  levelPrices: Record<string, number>;
  spend: { month: string; usd: number; budget: number };
}

const DAY = 86_400_000;
const ZONE_ENTER = 70;
const ZONE_LEAVE = 62; // gap stops an asset hovering at 70 from re-firing
const FAILING_CHECKS = 6;
const MAJORS = new Set(["BTC", "ETH"]);

export function evaluateAlerts(
  input: AlertInput,
  settings: AlertSettings,
  prev: AlertState,
  now = Date.now(),
): { alerts: Alert[]; state: AlertState; firedLevels: string[] } {
  const state: AlertState = { inZone: { ...prev.inZone }, sentAt: {}, failing: {} };
  for (const [k, t] of Object.entries(prev.sentAt)) if (now - t < 60 * DAY) state.sentAt[k] = t;

  const alerts: Alert[] = [];
  const fire = (key: string, cooldownMs: number, text: string, urgent = false) => {
    if (state.sentAt[key] != null && now - state.sentAt[key] < cooldownMs) return;
    state.sentAt[key] = now;
    alerts.push({ key, text, urgent });
  };

  for (const r of input.insights.radar) {
    const id = r.market === "stock" ? `stock:${r.key}` : r.key; // a coin and a stock can share a ticker
    const was = state.inZone[id] ?? false;
    const is = was ? r.score >= ZONE_LEAVE : r.score >= ZONE_ENTER;
    state.inZone[id] = is;
    if (settings.buyZone && is && !was) {
      const level = r.levels[0];
      fire(
        `zone:${id}`,
        3 * DAY,
        `🎯 **${r.key} entered the strong buy zone** (score ${Math.round(r.score)}) at ${fmtPrice(r.price)}` +
          (level ? `\nNext buy level ${fmtPrice(level.price)} (${fmtPct(level.distancePct, true)})` : "") +
          (r.flags.length ? `\n⚠️ ${r.flags.map((f) => FLAG_TEXT[f]).join("; ")}` : ""),
      );
    }
    const limit = r.market === "stock" || MAJORS.has(r.key) ? settings.majorsDipPct : settings.othersDipPct;
    if (settings.bigDip && r.change7dPct != null && r.change7dPct <= -limit) {
      fire(`dip:${id}`, 7 * DAY, `📉 **${r.key} is down ${fmtPct(-r.change7dPct)} in 7 ${r.market === "stock" ? "trading days" : "days"}**, now ${fmtPrice(r.price)}`);
    }
  }

  if (settings.loan) {
    for (const l of input.insights.loans) {
      if (l.ltvPct == null || l.ltvPct < settings.loanLtvPct) continue;
      fire(
        `loan:${l.key}`,
        DAY,
        `🚨 **${l.protocol} loan is at ${l.ltvPct.toFixed(0)}% of its collateral** (your limit is ${settings.loanLtvPct}%). Repay some or add collateral to stay clear of liquidation.`,
        true,
      );
    }
  }

  if (settings.depeg) {
    for (const [symbol, price] of Object.entries(input.stablePrices)) {
      // Far below a dollar is bad data or a worthless lookalike token, not a depeg in progress.
      if (price >= settings.depegBelow || price < 0.2) continue;
      fire(`depeg:${symbol}`, DAY, `🚨 **${symbol} is off its peg** at $${price.toFixed(4)}`, true);
    }
  }

  const firedLevels: string[] = [];
  for (const l of settings.levels) {
    if (l.firedAt) continue;
    const price = input.levelPrices[`${l.market}:${l.symbol}`];
    if (price == null) continue;
    if (l.direction === "below" ? price > l.price : price < l.price) continue;
    firedLevels.push(l.id);
    alerts.push({
      key: `level:${l.id}`,
      urgent: false,
      text: `🔔 **${l.symbol} is ${l.direction} ${fmtPrice(l.price)}**, now ${fmtPrice(price)}`,
    });
  }

  for (const label of input.insights.sourcesFailing) {
    // An expired login has its own message below.
    if (label === "Schwab" && (input.insights.schwabExpires ?? 0) <= now) continue;
    const n = (prev.failing[label] ?? 0) + 1;
    state.failing[label] = n;
    if (settings.housekeeping && n >= FAILING_CHECKS) {
      fire(`source:${label}`, 3 * DAY, `🔧 ${label} hasn't loaded for the last ${n} checks, so your totals are incomplete.`);
    }
  }
  const expires = input.insights.schwabExpires;
  if (settings.housekeeping && expires != null && expires - now < DAY) {
    const gone = expires <= now;
    fire(
      `schwab:${gone ? "expired" : "soon"}`,
      gone ? 3 * DAY : 2 * DAY,
      gone
        ? "🔑 Your Schwab login has expired, so stock positions are frozen. Sign in again from the Stocks page."
        : "🔑 Your Schwab login runs out within a day (Schwab limits it to 7 days). Sign in again from the Stocks page.",
    );
  }
  const { month, usd, budget } = input.spend;
  if (settings.housekeeping && budget > 0 && usd >= budget * 0.8) {
    fire(`spend:${month}`, 32 * DAY, `🔧 AI spend is $${usd.toFixed(2)} of this month's $${budget} cap.`);
  }

  return { alerts, state, firedLevels };
}

const num = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === "string" && !v.trim() ? NaN : Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

/** Clean stored or submitted settings; anything invalid falls back to its default. */
export function cleanSettings(raw: unknown): AlertSettings {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof AlertSettings, unknown>>;
  const d = DEFAULT_SETTINGS;
  const bool = (k: "buyZone" | "bigDip" | "loan" | "depeg" | "housekeeping" | "botLoss" | "botLiquidation") => (typeof s[k] === "boolean" ? s[k] : d[k]);
  return {
    buyZone: bool("buyZone"),
    bigDip: bool("bigDip"),
    majorsDipPct: num(s.majorsDipPct, 1, 90, d.majorsDipPct),
    othersDipPct: num(s.othersDipPct, 1, 90, d.othersDipPct),
    loan: bool("loan"),
    loanLtvPct: num(s.loanLtvPct, 5, 99, d.loanLtvPct),
    depeg: bool("depeg"),
    depegBelow: num(s.depegBelow, 0.5, 0.999, d.depegBelow),
    housekeeping: bool("housekeeping"),
    botLoss: bool("botLoss"),
    botLossPct: num(s.botLossPct, 1, 100, d.botLossPct),
    botLiquidation: bool("botLiquidation"),
    botLiquidationPct: num(s.botLiquidationPct, 1, 90, d.botLiquidationPct),
    levels: Array.isArray(s.levels) ? (s.levels as PriceLevel[]).slice(0, MAX_LEVELS) : [],
  };
}

export function parseLevel(
  raw: { symbol: string; market: string; direction: string; price: string },
  id: string,
): PriceLevel | null {
  const symbol = /%/.test(raw.symbol) ? null : normalizeSymbol(raw.symbol);
  const price = Number(raw.price);
  if (!symbol || !(price > 0) || !Number.isFinite(price)) return null;
  if (raw.market !== "crypto" && raw.market !== "stock") return null;
  if (raw.direction !== "below" && raw.direction !== "above") return null;
  return { id, symbol, market: raw.market, direction: raw.direction, price };
}
