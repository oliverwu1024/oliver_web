import { aggregate, WEEK_OFFSET } from "@/lib/market/aggregate";
import { ORDER_TZ, zonedToUtc } from "@/lib/market/zoned";
import type { Candle, Interval, Market } from "@/lib/market/types";

/**
 * Price history for the demo. Real daily prices for a fixed list of well-known names
 * when the site has them, otherwise invented ones that are the same on every visit
 * and always end today. The list is chosen by hand and has nothing to do with the
 * real portfolio.
 */

export interface DemoAsset {
  symbol: string;
  name: string;
  market: Market;
  /** The rest is only for invented prices, when there are no real ones. The price the line ends at. */
  price: number;
  /** Usual daily move, as a share of the price. */
  swing: number;
  /** How closely it follows everything else, from 0 to 1. */
  follows: number;
  /** [days ago, price compared with today's]: the rough shape of the line. Ending on a day to come leaves it still moving today. */
  shape: [number, number][];
}

export const ASSETS: DemoAsset[] = [
  { symbol: "VT", name: "Vanguard Total World Stock ETF", market: "stock", price: 132.4, swing: 0.008, follows: 0.9, shape: [[2200, 0.48], [1300, 0.66], [700, 0.8], [300, 0.92], [60, 1.01], [0, 1]] },
  { symbol: "VGT", name: "Vanguard Information Technology ETF", market: "stock", price: 705.2, swing: 0.012, follows: 0.88, shape: [[2200, 0.32], [1300, 0.5], [700, 0.7], [300, 0.9], [45, 1.06], [0, 1]] },
  { symbol: "MSFT", name: "Microsoft", market: "stock", price: 482.6, swing: 0.015, follows: 0.7, shape: [[2200, 0.4], [1300, 0.6], [700, 0.85], [250, 0.95], [90, 1.06], [26, 1.03], [-6, 0.98]] },
  { symbol: "NVDA", name: "NVIDIA", market: "stock", price: 181.9, swing: 0.026, follows: 0.7, shape: [[2200, 0.08], [1300, 0.15], [700, 0.5], [250, 0.72], [40, 0.95], [0, 1]] },
  { symbol: "JNJ", name: "Johnson & Johnson", market: "stock", price: 203.5, swing: 0.01, follows: 0.35, shape: [[2200, 0.8], [1300, 0.85], [700, 0.78], [300, 0.8], [80, 0.95], [15, 1.02], [-8, 0.99]] },
  // Not owned. They fill the Markets page.
  { symbol: "BND", name: "Vanguard Total Bond Market ETF", market: "stock", price: 74.1, swing: 0.003, follows: 0.1, shape: [[2200, 1.12], [1300, 0.98], [700, 0.97], [0, 1]] },
  { symbol: "IWM", name: "iShares Russell 2000 ETF", market: "stock", price: 247.3, swing: 0.013, follows: 0.8, shape: [[2200, 0.68], [1300, 0.82], [700, 0.8], [200, 0.92], [0, 1]] },
  { symbol: "UNP", name: "Union Pacific", market: "stock", price: 231.8, swing: 0.013, follows: 0.5, shape: [[2200, 0.8], [1300, 1.05], [500, 1.0], [200, 1.06], [40, 1.02], [-6, 0.99]] },
  { symbol: "XOM", name: "Exxon Mobil", market: "stock", price: 117.6, swing: 0.014, follows: 0.4, shape: [[2200, 0.45], [1300, 0.8], [700, 1.0], [250, 0.95], [0, 1]] },
  { symbol: "DIS", name: "Walt Disney", market: "stock", price: 112.3, swing: 0.016, follows: 0.55, shape: [[2200, 1.3], [1300, 0.9], [700, 0.85], [250, 0.95], [0, 1]] },
  { symbol: "KO", name: "Coca-Cola", market: "stock", price: 69.8, swing: 0.008, follows: 0.3, shape: [[2200, 0.8], [1300, 0.9], [700, 0.95], [0, 1]] },
  { symbol: "BTC", name: "Bitcoin", market: "crypto", price: 84200, swing: 0.022, follows: 0.6, shape: [[2200, 0.2], [1500, 0.55], [1100, 0.28], [600, 0.7], [220, 1.25], [60, 1.07], [0, 1]] },
  { symbol: "ETH", name: "Ethereum", market: "crypto", price: 2860, swing: 0.03, follows: 0.62, shape: [[2200, 0.15], [1500, 1.2], [1100, 0.6], [600, 1.05], [220, 1.5], [60, 1.3], [22, 1.2], [-6, 0.97]] },
  { symbol: "SOL", name: "Solana", market: "crypto", price: 152.4, swing: 0.036, follows: 0.6, shape: [[1900, 0.05], [1500, 0.9], [1100, 0.16], [600, 0.85], [220, 1.3], [60, 0.94], [0, 1]] },
  { symbol: "LINK", name: "Chainlink", market: "crypto", price: 14.85, swing: 0.034, follows: 0.55, shape: [[2200, 0.5], [1500, 1.7], [1100, 0.5], [600, 1], [220, 1.5], [60, 1.16], [18, 1.1], [-8, 0.98]] },
  { symbol: "AVAX", name: "Avalanche", market: "crypto", price: 21.6, swing: 0.037, follows: 0.6, shape: [[2000, 0.4], [1500, 3.4], [1100, 0.6], [600, 1.5], [220, 1.4], [0, 1]] },
  { symbol: "ADA", name: "Cardano", market: "crypto", price: 0.512, swing: 0.034, follows: 0.6, shape: [[2200, 0.3], [1500, 3.2], [1100, 0.7], [600, 1.1], [220, 1.5], [0, 1]] },
  { symbol: "UNI", name: "Uniswap", market: "crypto", price: 7.35, swing: 0.036, follows: 0.55, shape: [[2100, 0.9], [1500, 3], [1100, 0.8], [600, 1.1], [220, 1.3], [0, 1]] },
  { symbol: "AAVE", name: "Aave", market: "crypto", price: 188.2, swing: 0.037, follows: 0.55, shape: [[2100, 0.4], [1500, 1.6], [1100, 0.4], [600, 0.8], [220, 1.3], [0, 1]] },
  { symbol: "USDC", name: "USD Coin", market: "crypto", price: 1, swing: 0.0003, follows: 0, shape: [[2200, 1], [0, 1]] },
];

export const assetOf = (market: Market, symbol: string) => ASSETS.find((a) => a.market === market && a.symbol === symbol);

const DAY = 86_400;
const OLDEST = 2200;
const INTRADAY_DAYS = 60;
const QUARTER = 900;

/** Random numbers that come out the same every time. */
export function dice(seed: string) {
  let s = 2166136261;
  for (const ch of seed) s = Math.imul(s ^ ch.charCodeAt(0), 16777619);
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  /** Bell-shaped, around zero. */
  return () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

/** The shape's price `ago` days back, smoothly between its points. */
function along(shape: DemoAsset["shape"], ago: number): number {
  const i = shape.findIndex(([d]) => d <= ago);
  if (i <= 0) return shape[i === 0 ? 0 : shape.length - 1][1];
  const [[d0, v0], [d1, v1]] = [shape[i - 1], shape[i]];
  const x = (d0 - ago) / (d0 - d1);
  return v0 * (v1 / v0) ** (x * x * (3 - 2 * x));
}

const round = (v: number) => Number(v.toPrecision(6));

const opens = (t: number) => zonedToUtc(`${new Date(t * 1000).toISOString().slice(0, 10)}T09:30`, ORDER_TZ)! / 1000;
/** When a day's trading starts and stops, in unix seconds. */
export const hours = (market: Market, t: number): [number, number] => (market === "crypto" ? [t, t + DAY] : [opens(t), opens(t) + 6.5 * 3600]);

export interface Prices {
  daily: Candle[];
  /** Any bar length, as far back as the demo has it. */
  bars: (interval: Interval) => Candle[];
  /** The price at a moment in the past. */
  at: (ms: number) => number;
  /** Real daily prices, rather than invented ones. */
  real: boolean;
}

/** Invented daily bars that end today. */
function invented(a: DemoAsset, now: number): Candle[] {
  const nowS = Math.floor(now / 1000);
  const today = Math.floor(nowS / DAY) * DAY;
  const everyone = dice("everyone");
  const own = dice(a.symbol);
  const oldest = Math.min(OLDEST, a.shape[0][0]);

  // Wandering that always drifts back to the shape.
  const wander: number[] = [];
  let w = 0;
  for (let ago = OLDEST; ago >= 0; ago--) {
    w = w * 0.97 + a.swing * (a.follows * everyone() + Math.sqrt(1 - a.follows ** 2) * own());
    wander[ago] = w;
  }
  const close = (ago: number) => a.price * (along(a.shape, ago) / along(a.shape, 0)) * Math.exp(wander[ago] - wander[0]);

  const daily: Candle[] = [];
  let before = close(oldest);
  for (let ago = oldest; ago >= 0; ago--) {
    const t = today - ago * DAY;
    const reach = [Math.abs(own()), Math.abs(own()), Math.abs(own())];
    // Weekends, and today until the market opens. Opening times are slow to work out, so only for today.
    if (a.market === "stock" && ([0, 6].includes(new Date(t * 1000).getUTCDay()) || (ago === 0 && hours("stock", t)[0] >= nowS))) continue;
    const c = close(ago);
    daily.push({
      t, o: round(before), c: round(c),
      h: round(Math.max(before, c) * (1 + reach[0] * a.swing * 0.45)),
      l: round(Math.min(before, c) * (1 - reach[1] * a.swing * 0.45)),
      v: Math.round((4e8 / a.price) * (0.7 + reach[2] * 0.5)),
    });
    before = c;
  }
  return daily;
}

/** Real daily bars when there are some, otherwise invented ones. Shorter bars are always made up from the daily ones. */
export function pricesOf(a: DemoAsset, now: number, real: Candle[] | null = null): Prices {
  const nowS = Math.floor(now / 1000);
  const fromSite = real?.filter((c) => c.t <= nowS) ?? [];
  const daily = fromSite.length > 1 ? fromSite : invented(a, now);

  const intraday = () => daily.slice(-INTRADAY_DAYS).flatMap((d) => {
    const roll = dice(`${a.symbol}${d.t}`);
    const [start, stop] = hours(a.market, d.t);
    const end = Math.min(stop, nowS);
    const n = Math.max(1, Math.ceil((end - start) / QUARTER));
    const inside = (v: number) => Math.min(d.h, Math.max(d.l, v));
    const out: Candle[] = [];
    let off = 0;
    let o = d.o;
    for (let i = 1; i <= n; i++) {
      off = off * 0.95 + roll() * (d.h - d.l) * 0.06;
      // Ends exactly where the day does.
      const c = i === n ? d.c : inside(d.o + (d.c - d.o) * (i / n) + off * Math.sin((Math.PI * i) / n));
      const reach = Math.abs(roll()) * (d.h - d.l) * 0.02;
      out.push({ t: start + (i - 1) * QUARTER, o: round(o), c: round(c), h: round(inside(Math.max(o, c) + reach)), l: round(inside(Math.min(o, c) - reach)), v: Math.round(d.v / n) });
      o = c;
    }
    return out;
  });

  const bars = (interval: Interval): Candle[] => {
    if (interval === "1d") return daily;
    if (interval === "1w") return aggregate(daily, 7 * DAY, WEEK_OFFSET);
    const fine = intraday();
    return interval === "15m" ? fine : aggregate(fine, interval === "1h" ? 3600 : 4 * 3600);
  };

  const at = (ms: number) => {
    const t = ms / 1000;
    const ends = (c: Candle) => Math.min(c.t + DAY, nowS);
    let i = daily.length - 1;
    while (i > 0 && ends(daily[i - 1]) >= t) i--;
    if (t >= ends(daily[i]) || i === 0) return daily[i].c;
    const from = ends(daily[i - 1]);
    return daily[i - 1].c + (daily[i].c - daily[i - 1].c) * ((t - from) / (ends(daily[i]) - from || 1));
  };
  return { daily, bars, at, real: daily === fromSite };
}
