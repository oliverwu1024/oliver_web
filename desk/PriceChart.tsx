"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  adx,
  atr,
  bollinger,
  donchian,
  ema,
  fibonacci,
  ichimoku,
  keltner,
  macd,
  obv,
  pivotPoints,
  rsi,
  sma,
  stochastic,
  stochRsi,
  supportResistance,
  vwap,
  type Series,
} from "@/lib/market/indicators";
import { INTERVAL_SECONDS, type Candle, type Interval } from "@/lib/market/types";
import { fmtPrice } from "@/lib/portfolio/format";

// ---------------------------------------------------------------------------
// Indicator catalogue
// ---------------------------------------------------------------------------

const OVERLAYS = {
  sma20: "SMA 20",
  sma50: "SMA 50",
  sma200: "SMA 200",
  ema21: "EMA 21",
  bb: "Bollinger",
  keltner: "Keltner",
  donchian: "Donchian",
  ichimoku: "Ichimoku",
  vwap: "VWAP 20",
  sr: "Support / resistance",
  fib: "Fibonacci",
  pivots: "Pivots",
} as const;

const PANELS = {
  volume: "Volume",
  rsi: "RSI",
  macd: "MACD",
  stoch: "Stochastic",
  stochrsi: "Stoch RSI",
  adx: "ADX / DMI",
  atr: "ATR",
  obv: "OBV",
} as const;

type IndicatorKey = keyof typeof OVERLAYS | keyof typeof PANELS;
const DEFAULT_ON: IndicatorKey[] = ["sma50", "sma200", "sr", "volume", "rsi"];
const STORAGE_KEY = "pf-chart-indicators";
// The desk starts with a calmer chart and remembers its own choices.
const DESK_ON: IndicatorKey[] = ["sma20"];
const DESK_STORAGE_KEY = "desk-chart-indicators";

/** Extra lines an owner page can add (average cost, buy zones, alerts…). */
export interface ChartLine {
  price: number;
  label: string;
  color?: "accent" | "gain" | "loss" | "muted" | "level";
  dashed?: boolean;
}

export interface ChartMarker {
  t: number; // unix seconds
  label: string;
}

// ---------------------------------------------------------------------------
// Persisted indicator selection (localStorage, hydration-safe)
// ---------------------------------------------------------------------------

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
}

function useIndicators(storageKey: string, defaults: IndicatorKey[]): [Set<IndicatorKey>, (k: IndicatorKey) => void] {
  const raw = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(storageKey),
    () => null,
  );
  const on = useMemo(() => {
    try {
      const parsed = raw ? (JSON.parse(raw) as IndicatorKey[]) : defaults;
      return new Set(parsed.filter((k) => k in OVERLAYS || k in PANELS));
    } catch {
      return new Set(defaults);
    }
  }, [raw, defaults]);
  const toggle = (k: IndicatorKey) => {
    const next = new Set(on);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    localStorage.setItem(storageKey, JSON.stringify([...next]));
    window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
  };
  return [on, toggle];
}

/** Re-render when the site theme flips (data-theme on <html>). */
function useThemeVersion() {
  return useSyncExternalStore(
    (cb) => {
      const obs = new MutationObserver(cb);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => obs.disconnect();
    },
    () => document.documentElement.getAttribute("data-theme") ?? "dark",
    () => "dark",
  );
}

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// ---------------------------------------------------------------------------

interface Legend {
  o: number;
  h: number;
  l: number;
  c: number;
  t: number;
}

const NO_LINES: ChartLine[] = [];
const NO_MARKERS: ChartMarker[] = [];

export default function PriceChart({
  candles,
  interval,
  lines = NO_LINES,
  markers = NO_MARKERS,
  visibleFrom = null,
  desk = false,
  pick,
}: {
  candles: Candle[];
  interval: Interval;
  /** Unix seconds of the first bar to show; earlier bars stay scrollable (null = all). */
  visibleFrom?: number | null;
  lines?: ChartLine[];
  markers?: ChartMarker[];
  /** The new design: indicator buttons tucked away, page font. */
  desk?: boolean;
  /** A price the owner sets by clicking the chart. */
  pick?: { price: number | null; label: string; onPick: (price: number) => void };
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [prices, setPrices] = useState<ISeriesApi<"Candlestick"> | null>(null);
  const onPick = useRef(pick?.onPick);
  useEffect(() => {
    onPick.current = pick?.onPick;
  });
  const picking = !!pick;
  const [on, toggle] = useIndicators(desk ? DESK_STORAGE_KEY : STORAGE_KEY, desk ? DESK_ON : DEFAULT_ON);
  const theme = useThemeVersion();
  const [legend, setLegend] = useState<Legend | null>(null);

  const panelCount = (Object.keys(PANELS) as IndicatorKey[]).filter((k) => on.has(k)).length;
  const height = 420 + panelCount * 130;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || candles.length === 0) return;

    const c = {
      fg: cssVar("--foreground"),
      muted: cssVar("--muted"),
      accent: cssVar("--accent"),
      gain: cssVar("--gain"),
      loss: cssVar("--loss"),
      s1: cssVar("--series-1"),
      s2: cssVar("--series-2"),
      s3: cssVar("--series-3"),
      grid: theme === "light" ? "rgba(30,41,59,0.07)" : "rgba(232,232,237,0.06)",
    };
    const palette = { accent: c.accent, gain: c.gain, loss: c.loss, muted: c.muted, level: cssVar("--level") || c.gain };
    const intraday = interval === "15m" || interval === "1h" || interval === "4h";

    const chart: IChartApi = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: c.muted,
        fontSize: desk ? 12 : 11,
        ...(desk ? { fontFamily: getComputedStyle(el).fontFamily } : {}),
        attributionLogo: true, // required by the library's licence
        panes: { separatorColor: c.grid, enableResize: true },
      },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: intraday, rightOffset: 6 },
    });

    // The library writes every time in UTC, so move short bars to the viewer's clock. One offset for
    // all of them: following each clock change would give two bars the same time.
    const shift = intraday ? -new Date((candles.at(-1)?.t ?? 0) * 1000).getTimezoneOffset() * 60 : 0;
    const time = (t: number) => (t + shift) as UTCTimestamp;
    const closes = candles.map((x) => x.c);
    const step = INTERVAL_SECONDS[interval];
    const timeAt = (i: number) =>
      i < candles.length ? candles[i].t : candles[candles.length - 1].t + (i - candles.length + 1) * step;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: c.gain,
      downColor: c.loss,
      wickUpColor: c.gain,
      wickDownColor: c.loss,
      borderVisible: false,
      priceFormat: { type: "custom", formatter: (p: number) => fmtPrice(p), minMove: 1e-8 },
    });
    candleSeries.setData(
      candles.map((x) => ({ time: time(x.t), open: x.o, high: x.h, low: x.l, close: x.c })),
    );

    /** Plot a series; `shift` moves values right (+) or left (−) by bars. */
    const line = (values: Series, color: string, pane = 0, opts: { width?: 1 | 2; dashed?: boolean; title?: string; shift?: number } = {}) => {
      const s = chart.addSeries(
        LineSeries,
        {
          color,
          lineWidth: opts.width ?? 1,
          lineStyle: opts.dashed ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: pane > 0,
          crosshairMarkerVisible: false,
          title: opts.title ?? "",
        },
        pane,
      );
      const shift = opts.shift ?? 0;
      const data: { time: UTCTimestamp; value: number }[] = [];
      values.forEach((v, i) => {
        const j = i + shift;
        if (v != null && j >= 0) data.push({ time: time(timeAt(j)), value: v });
      });
      s.setData(data);
      return s;
    };

    const hline = (s: ISeriesApi<"Line" | "Candlestick" | "Histogram">, price: number, color: string, title = "", dashed = true) =>
      s.createPriceLine({
        price,
        color,
        lineWidth: 1,
        lineStyle: dashed ? LineStyle.Dashed : LineStyle.Dotted,
        axisLabelVisible: title !== "",
        title,
      });

    // ---- overlays
    if (on.has("sma20")) line(sma(closes, 20), c.s3, 0, { title: "20" });
    if (on.has("sma50")) line(sma(closes, 50), c.s1, 0, { width: 2, title: "50" });
    if (on.has("sma200")) line(sma(closes, 200), c.s2, 0, { width: 2, title: "200" });
    if (on.has("ema21")) line(ema(closes, 21), c.accent, 0, { title: "E21" });
    if (on.has("bb")) {
      const b = bollinger(closes);
      line(b.upper, c.muted, 0);
      line(b.mid, c.muted, 0, { dashed: true });
      line(b.lower, c.muted, 0);
    }
    if (on.has("keltner")) {
      const k = keltner(candles);
      line(k.upper, c.s3, 0, { dashed: true });
      line(k.lower, c.s3, 0, { dashed: true });
    }
    if (on.has("donchian")) {
      const d = donchian(candles);
      line(d.upper, c.s1, 0, { dashed: true });
      line(d.lower, c.s1, 0, { dashed: true });
    }
    if (on.has("ichimoku")) {
      const ich = ichimoku(candles);
      line(ich.tenkan, c.s1, 0, { title: "Tenkan" });
      line(ich.kijun, c.loss, 0, { title: "Kijun" });
      line(ich.senkouA, c.gain, 0, { shift: ich.displacement, dashed: true });
      line(ich.senkouB, c.loss, 0, { shift: ich.displacement, dashed: true });
      line(ich.chikou, c.muted, 0, { shift: -ich.displacement });
    }
    if (on.has("vwap")) line(vwap(candles, 20), c.accent, 0, { dashed: true, title: "VWAP" });
    if (on.has("sr")) {
      for (const lv of supportResistance(candles, interval === "1w" ? 3 : 5)) {
        hline(candleSeries, lv.price, lv.kind === "support" ? c.gain : c.loss, `${lv.kind === "support" ? "S" : "R"}×${lv.touches}`);
      }
    }
    if (on.has("fib")) {
      const f = fibonacci(candles);
      f?.levels.forEach((lv) => hline(candleSeries, lv.price, c.accent, `Fib ${lv.ratio}`, false));
    }
    if (on.has("pivots") && candles.length > 1) {
      const p = pivotPoints(candles[candles.length - 2]);
      (["s2", "s1", "p", "r1", "r2"] as const).forEach((k) =>
        hline(candleSeries, p[k], k === "p" ? c.muted : k.startsWith("s") ? c.gain : c.loss, k.toUpperCase(), false),
      );
    }
    for (const l of lines) hline(candleSeries, l.price, palette[l.color ?? "accent"], l.label, l.dashed ?? true);
    if (markers.length) {
      const ms: SeriesMarker<Time>[] = markers
        .filter((m) => m.t >= candles[0].t)
        .map((m) => {
          // Snap to the bar that contains the marker time.
          const bar = [...candles].reverse().find((x) => x.t <= m.t) ?? candles[0];
          const marker: SeriesMarker<Time> = {
            time: time(bar.t),
            position: "belowBar",
            color: c.accent,
            shape: "arrowUp",
            text: m.label,
          };
          return marker;
        })
        .sort((a, b) => (a.time as number) - (b.time as number));
      createSeriesMarkers(candleSeries, ms);
    }

    // ---- panels (each in its own pane, in catalogue order)
    let pane = 0;
    const nextPane = () => ++pane;

    if (on.has("volume")) {
      const p = nextPane();
      const vol = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, priceLineVisible: false, title: "Vol" }, p);
      vol.setData(
        candles.map((x, i) => ({
          time: time(x.t),
          value: x.v,
          color: (i === 0 || x.c >= candles[i - 1].c ? c.gain : c.loss) + "80",
        })),
      );
    }
    if (on.has("rsi")) {
      const p = nextPane();
      const s = line(rsi(closes, 14), c.accent, p, { title: "RSI 14" });
      hline(s, 70, c.loss);
      hline(s, 30, c.gain);
    }
    if (on.has("macd")) {
      const p = nextPane();
      const m = macd(closes);
      const h = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, p);
      h.setData(
        m.hist.flatMap((v, i) =>
          v == null ? [] : [{ time: time(candles[i].t), value: v, color: (v >= 0 ? c.gain : c.loss) + "99" }],
        ),
      );
      line(m.macd, c.s1, p, { title: "MACD" });
      line(m.signal, c.s2, p, { title: "Signal" });
    }
    if (on.has("stoch")) {
      const p = nextPane();
      const s = stochastic(candles);
      const k = line(s.k, c.s1, p, { title: "%K" });
      line(s.d, c.s2, p, { title: "%D" });
      hline(k, 80, c.loss);
      hline(k, 20, c.gain);
    }
    if (on.has("stochrsi")) {
      const p = nextPane();
      const s = stochRsi(closes);
      const k = line(s.k, c.s1, p, { title: "StochRSI K" });
      line(s.d, c.s2, p, { title: "D" });
      hline(k, 80, c.loss);
      hline(k, 20, c.gain);
    }
    if (on.has("adx")) {
      const p = nextPane();
      const a = adx(candles);
      const s = line(a.adx, c.fg, p, { width: 2, title: "ADX" });
      line(a.plusDi, c.gain, p, { title: "+DI" });
      line(a.minusDi, c.loss, p, { title: "−DI" });
      hline(s, 25, c.muted);
    }
    if (on.has("atr")) line(atr(candles), c.s3, nextPane(), { title: "ATR 14" });
    if (on.has("obv")) line(obv(candles), c.s1, nextPane(), { title: "OBV" });

    const panes = chart.panes();
    panes.forEach((p, i) => p.setHeight(i === 0 ? 400 : 120));

    // Frame the chosen range; earlier history (used for indicator warm-up) stays scrollable.
    const found = visibleFrom == null ? 0 : candles.findIndex((x) => x.t >= visibleFrom);
    const firstIdx = found === -1 ? candles.length - 1 : found;
    chart.timeScale().setVisibleLogicalRange({ from: firstIdx - 0.5, to: candles.length + 2 });

    chart.subscribeClick((p) => {
      const price = p.point && p.paneIndex !== undefined && p.paneIndex > 0 ? null : p.point && candleSeries.coordinateToPrice(p.point.y);
      if (price != null && price > 0) onPick.current?.(price);
    });
    setPrices(candleSeries);

    const byTime = new Map(candles.map((x) => [time(x.t) as number, x]));
    chart.subscribeCrosshairMove((param) => {
      const bar = param.time != null ? byTime.get(param.time as number) : undefined;
      setLegend(bar ? { o: bar.o, h: bar.h, l: bar.l, c: bar.c, t: bar.t } : null);
    });

    return () => {
      setPrices(null);
      chart.remove();
    };
  }, [candles, interval, on, theme, lines, markers, visibleFrom, desk]);

  // Kept apart from the chart above, so typing a price doesn't redraw everything.
  const pickPrice = pick?.price ?? null;
  const pickLabel = pick?.label ?? "";
  useEffect(() => {
    if (!prices || pickPrice == null || !(pickPrice > 0)) return;
    const line = prices.createPriceLine({ price: pickPrice, color: cssVar("--accent"), lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: pickLabel });
    return () => {
      try {
        prices.removePriceLine(line);
      } catch {
        // The chart was already removed, and its lines with it.
      }
    };
  }, [prices, pickPrice, pickLabel]);

  const shown = legend ?? (() => {
    const x = candles[candles.length - 1];
    return x ? { o: x.o, h: x.h, l: x.l, c: x.c, t: x.t } : null;
  })();

  const chip = (k: IndicatorKey, label: string) => (
    <button
      key={k}
      type="button"
      onClick={() => toggle(k)}
      aria-pressed={on.has(k)}
      className={`px-2.5 py-1 text-xs font-mono rounded-md border transition-colors ${
        on.has(k)
          ? "bg-accent/15 border-accent/40 text-foreground"
          : "border-foreground/10 text-muted hover:text-foreground"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-3">
      {desk ? (
        <details>
          <summary>Indicators</summary>
          <div className="dk-chips">
            {(Object.entries({ ...OVERLAYS, ...PANELS }) as [IndicatorKey, string][]).map(([k, l]) => (
              <button key={k} type="button" className="dk-option" onClick={() => toggle(k)} aria-pressed={on.has(k)}>{l}</button>
            ))}
          </div>
        </details>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted w-16">Overlays</span>
            {(Object.entries(OVERLAYS) as [IndicatorKey, string][]).map(([k, l]) => chip(k, l))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted w-16">Panels</span>
            {(Object.entries(PANELS) as [IndicatorKey, string][]).map(([k, l]) => chip(k, l))}
          </div>
        </div>
      )}

      {shown && (
        <div className="flex flex-wrap gap-x-4 text-xs font-mono tabular-nums text-muted">
          <span>
            {new Date(shown.t * 1000).toLocaleString(undefined, {
              day: "numeric",
              month: "short",
              year: "numeric",
              timeZone: interval === "1d" || interval === "1w" ? "UTC" : undefined, // a day's bar is that day everywhere
              hour: interval === "1d" || interval === "1w" ? undefined : "numeric",
              minute: interval === "15m" ? "2-digit" : undefined,
            })}
          </span>
          <span>O <span className="text-foreground">{fmtPrice(shown.o)}</span></span>
          <span>H <span className="text-foreground">{fmtPrice(shown.h)}</span></span>
          <span>L <span className="text-foreground">{fmtPrice(shown.l)}</span></span>
          <span>C <span className={shown.c >= shown.o ? "text-gain" : "text-loss"}>{fmtPrice(shown.c)}</span></span>
        </div>
      )}

      <div ref={containerRef} style={{ height, cursor: picking ? "crosshair" : undefined }} className="w-full" />
    </div>
  );
}
