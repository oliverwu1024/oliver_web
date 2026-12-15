/** Hyperliquid replies → what the Bot page shows. Pure. Their numbers arrive as strings. */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => {
  const n = typeof v === "string" || typeof v === "number" ? Number(v) : NaN;
  if (!Number.isFinite(n) || v === "") throw new Error("Unexpected number from Hyperliquid");
  return n;
};
const maybe = (v: unknown) => (v == null ? null : num(v));
const EPS = 1e-9;

export const PERIODS = ["day", "week", "month", "allTime"] as const;
export type Period = (typeof PERIODS)[number];

export interface Performance {
  /** [ms, USD] */
  value: [number, number][];
  pnl: [number, number][];
  pnlUsd: number;
  volumeUsd: number;
  /** Return with deposits and withdrawals taken out, %. null until there is money to measure against. */
  returnPct: number | null;
  /** Worst fall from a peak, %, on the same basis (≤ 0). */
  maxDrawdownPct: number | null;
}

/**
 * Chain the profit of each step against the balance at its start, so adding or
 * removing money doesn't count as performance. Approximate: Hyperliquid gives
 * a few dozen points per period.
 */
export function performanceOf(value: [number, number][], pnl: [number, number][]): Pick<Performance, "returnPct" | "maxDrawdownPct"> {
  let index = 1;
  let peak = 1;
  let worst = 0;
  let steps = 0;
  for (let i = 1; i < Math.min(value.length, pnl.length); i++) {
    const start = value[i - 1][1];
    if (start < 1) continue;
    index *= Math.max(0, 1 + (pnl[i][1] - pnl[i - 1][1]) / start);
    peak = Math.max(peak, index);
    worst = Math.min(worst, index / peak - 1);
    steps++;
  }
  return steps ? { returnPct: (index - 1) * 100, maxDrawdownPct: worst * 100 } : { returnPct: null, maxDrawdownPct: null };
}

export function parsePortfolio(body: unknown): Record<Period, Performance> {
  const byPeriod = new Map(arr(body).map((e) => [arr(e)[0], obj(arr(e)[1])]));
  const series = (v: unknown) => arr(v).map((p): [number, number] => [num(arr(p)[0]), num(arr(p)[1])]);
  return Object.fromEntries(
    PERIODS.map((p) => {
      const d = byPeriod.get(p);
      if (!d) throw new Error("Hyperliquid's reply had no history");
      const value = series(d.accountValueHistory);
      const pnl = series(d.pnlHistory);
      return [p, { value, pnl, pnlUsd: (pnl.at(-1)?.[1] ?? 0) - (pnl[0]?.[1] ?? 0), volumeUsd: num(d.vlm), ...performanceOf(value, pnl) }];
    }),
  ) as Record<Period, Performance>;
}

export interface Position {
  coin: string;
  side: "long" | "short";
  size: number;
  entryUsd: number;
  markUsd: number;
  valueUsd: number;
  pnlUsd: number;
  /** Profit on the margin used, %. */
  roePct: number;
  leverage: number;
  liquidationUsd: number | null;
  /** Funding since it was opened; positive = received. */
  fundingUsd: number;
}

export function parsePositions(body: unknown): Position[] {
  return arr(obj(body).assetPositions).map((e) => {
    const p = obj(obj(e).position);
    const size = num(p.szi);
    const valueUsd = num(p.positionValue);
    return {
      coin: String(p.coin),
      side: size >= 0 ? ("long" as const) : ("short" as const),
      size: Math.abs(size),
      entryUsd: num(p.entryPx),
      markUsd: Math.abs(size) > EPS ? valueUsd / Math.abs(size) : 0,
      valueUsd,
      pnlUsd: num(p.unrealizedPnl),
      roePct: num(p.returnOnEquity) * 100,
      leverage: num(obj(p.leverage).value),
      liquidationUsd: maybe(p.liquidationPx),
      fundingUsd: 0 - num(obj(p.cumFunding).sinceOpen), // they count what was paid
    };
  }).sort((a, b) => b.valueUsd - a.valueUsd);
}

export interface Fill {
  id: string;
  coin: string;
  buy: boolean;
  price: number;
  size: number;
  before: number; // signed position before this fill
  time: number;
  action: string; // "Open Long", "Close Short", …
  /** Before fees: checked against real fills. */
  closedPnlUsd: number;
  feeUsd: number;
}

/** Newest first, as Hyperliquid sends them. Fees in other tokens (spot trades) are valued at the fill price. */
export function parseFills(body: unknown): Fill[] {
  return arr(body).map((e) => {
    const f = obj(e);
    const price = num(f.px);
    const fee = num(f.fee);
    return {
      id: String(f.tid),
      coin: String(f.coin),
      buy: f.side === "B",
      price,
      size: num(f.sz),
      before: num(f.startPosition),
      time: num(f.time),
      action: String(f.dir),
      closedPnlUsd: num(f.closedPnl),
      feeUsd: /^USD/.test(String(f.feeToken ?? "USDC").trim()) ? fee : fee * price,
    };
  });
}

export interface Trade {
  coin: string;
  side: "long" | "short";
  openedAt: number;
  closedAt: number;
  /** Largest size held, in USD at the average entry. */
  sizeUsd: number;
  /** After fees, before funding. */
  netUsd: number;
  feesUsd: number;
}

/**
 * Round trips: from no position back to no position, per coin. A fill that
 * flips long to short ends one trade and starts the next. Trades that began
 * before the oldest fill we have are left out, since their cost is unknown.
 */
export function tradesFrom(fills: Fill[]): Trade[] {
  const out: Trade[] = [];
  const byCoin = new Map<string, Fill[]>();
  for (const f of [...fills].reverse()) byCoin.set(f.coin, [...(byCoin.get(f.coin) ?? []), f]);

  for (const [coin, list] of byCoin) {
    let open: (Trade & { cost: number; size: number }) | null = null;
    let pos: number | null = null;
    const left = [...list];
    while (left.length) {
      // Fills in the same millisecond arrive in no reliable order: follow the position instead.
      let i = 0;
      if (pos != null) {
        const t = left[0].time;
        const k = left.findIndex((f) => f.time === t && Math.abs(f.before - pos!) < EPS * Math.max(1, Math.abs(pos!)) * 1e3);
        if (k >= 0) i = k;
      }
      const [f] = left.splice(i, 1);
      const delta = f.buy ? f.size : -f.size;
      const after = f.before + delta;
      const flat = (v: number) => Math.abs(v) < f.size * 1e-6;
      const start = (size: number, fee: number) => {
        open = { coin, side: delta > 0 ? "long" : "short", openedAt: f.time, closedAt: f.time, sizeUsd: 0, netUsd: -fee, feesUsd: fee, cost: size * f.price, size };
        open.sizeUsd = open.cost;
      };
      const finish = (fee: number) => {
        if (!open) return;
        const { side, openedAt, sizeUsd, netUsd, feesUsd } = open;
        out.push({ coin, side, openedAt, closedAt: f.time, sizeUsd, netUsd: netUsd + f.closedPnlUsd - fee, feesUsd: feesUsd + fee });
        open = null;
      };

      if (flat(f.before)) start(f.size, f.feeUsd);
      else if (f.before * after < 0 && !flat(after)) {
        const closing = Math.abs(f.before) / f.size;
        finish(f.feeUsd * closing);
        start(Math.abs(after), f.feeUsd * (1 - closing));
      } else if (flat(after)) finish(f.feeUsd);
      else if (open) {
        const o: Trade & { cost: number; size: number } = open;
        o.netUsd += f.closedPnlUsd - f.feeUsd;
        o.feesUsd += f.feeUsd;
        if (f.before * delta > 0) {
          o.cost += f.size * f.price;
          o.size += f.size;
        } else {
          o.cost *= 1 - f.size / o.size;
          o.size -= f.size;
        }
        o.sizeUsd = Math.max(o.sizeUsd, o.cost);
      }
      pos = flat(after) ? 0 : after;
    }
  }
  return out.sort((a, b) => b.closedAt - a.closedAt);
}

export interface TradeStats {
  count: number;
  winRatePct: number | null;
  /** Won ÷ lost, in dollars. Above 1 makes money; null with no losses yet. */
  profitFactor: number | null;
  avgWinUsd: number | null;
  avgLossUsd: number | null;
  netUsd: number;
  feesUsd: number;
  byCoin: { coin: string; count: number; winRatePct: number; netUsd: number }[];
}

export function tradeStats(trades: Trade[]): TradeStats {
  const sum = (t: Trade[]) => t.reduce((a, x) => a + x.netUsd, 0);
  const wins = trades.filter((t) => t.netUsd > 0);
  const losses = trades.filter((t) => t.netUsd <= 0);
  const lost = -sum(losses);
  const coins = [...new Set(trades.map((t) => t.coin))].map((coin) => {
    const t = trades.filter((x) => x.coin === coin);
    return { coin, count: t.length, winRatePct: (t.filter((x) => x.netUsd > 0).length / t.length) * 100, netUsd: sum(t) };
  });
  return {
    count: trades.length,
    winRatePct: trades.length ? (wins.length / trades.length) * 100 : null,
    profitFactor: lost > 0 ? sum(wins) / lost : null,
    avgWinUsd: wins.length ? sum(wins) / wins.length : null,
    avgLossUsd: losses.length ? -lost / losses.length : null,
    netUsd: sum(trades),
    feesUsd: trades.reduce((a, t) => a + t.feesUsd, 0),
    byCoin: coins.sort((a, b) => b.netUsd - a.netUsd),
  };
}

export interface OpenOrder {
  id: string;
  coin: string;
  buy: boolean;
  size: number;
  priceUsd: number;
  type: string;
  reduceOnly: boolean;
  placedAt: number;
}

export function parseOrders(body: unknown): OpenOrder[] {
  return arr(body).map((e) => {
    const o = obj(e);
    const trigger = o.isTrigger === true && num(o.triggerPx) > 0;
    return {
      id: String(o.oid), coin: String(o.coin), buy: o.side === "B", size: num(o.sz), priceUsd: num(trigger ? o.triggerPx : o.limitPx),
      type: String(o.orderType), reduceOnly: o.reduceOnly === true, placedAt: num(o.timestamp),
    };
  });
}

/** Funding over a period; positive = received. */
export const fundingTotal = (body: unknown) => arr(body).reduce<number>((a, e) => a + num(obj(obj(e).delta).usdc), 0);
