import type { NewsItem } from "@/lib/news/rss";
import type { Candle } from "@/lib/market/types";

/**
 * Reads the public market data the site sends the demo. Anything that doesn't look
 * right is left out, and the demo makes up its own prices or headlines instead.
 */

export interface DemoMarket {
  /** By "market:symbol". */
  bars: Map<string, Candle[]>;
  news: NewsItem[];
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown, most: number): v is string => typeof v === "string" && v.length > 0 && v.length <= most;
const TOPICS: NewsItem["topic"][] = ["markets", "crypto"];

function candles(rows: unknown): Candle[] | null {
  if (!Array.isArray(rows)) return null;
  const out: Candle[] = [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length !== 6 || !r.every(num)) return null;
    const [t, o, h, l, c, v] = r as number[];
    if (!(o > 0 && c > 0 && l > 0 && h >= Math.max(o, c) && l <= Math.min(o, c))) continue; // a bad bar from a source
    if (out.length && t <= out[out.length - 1].t) return null;
    out.push({ t, o, h, l, c, v });
  }
  return out.length > 1 ? out : null;
}

function story(s: unknown): NewsItem | null {
  if (!s || typeof s !== "object") return null;
  const x = s as Record<string, unknown>;
  if (!text(x.title, 400) || !text(x.url, 2000) || !/^https:\/\//.test(x.url) || !text(x.source, 100) || !num(x.time)) return null;
  const topic = TOPICS.find((t) => t === x.topic) ?? "markets";
  const assets = Array.isArray(x.assets) ? x.assets.filter((a): a is string => text(a, 20)) : [];
  return { title: x.title, url: x.url, source: x.source, time: x.time, summary: typeof x.summary === "string" ? x.summary.slice(0, 1000) : "", topic, assets };
}

export function readMarket(body: unknown): DemoMarket | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { bars?: unknown; news?: unknown };
  const bars = new Map<string, Candle[]>();
  if (b.bars && typeof b.bars === "object") {
    for (const [key, rows] of Object.entries(b.bars)) {
      const found = /^(stock|crypto):[A-Z0-9.]{1,10}$/.test(key) ? candles(rows) : null;
      if (found) bars.set(key, found);
    }
  }
  const news = Array.isArray(b.news) ? b.news.map(story).filter((s): s is NewsItem => s != null) : [];
  return bars.size || news.length ? { bars, news } : null;
}
