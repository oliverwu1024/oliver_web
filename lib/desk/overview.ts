import type { CashSummary } from "@/lib/portfolio/cash";
import type { BrokerageState } from "@/lib/schwab/brokerage";
import type { Snapshot } from "@/lib/portfolio/snapshot-shared";
import { coinOf, isStablecoin } from "@/lib/market/symbols";
import { cryptoTotals, olderCopies } from "@/lib/portfolio/totals";
import { BOT_SYMBOL, type Portfolio } from "@/lib/portfolio/types";
import { isEtf } from "@/lib/news/weights";
import type { StockOrder } from "./stock-order";
import type { DeskClass, DeskEvent, DeskOverview, DeskRow } from "./types";

/** Builds the desk's overview from loaded data. Pure, so the Rust version can be checked against the same tests. */

/** Coins worth less than this share one line. Stocks never do: the owner keeps small amounts of many, in an order of their own. */
export const SMALL_USD = 10;
const DUST_USD = 1;
const isSmall = (d: Draft) => Math.abs(d.valueUsd) < (d.kind === "stables" ? DUST_USD : d.market === "crypto" ? SMALL_USD : 0);

export interface OverviewInput {
  crypto: Portfolio;
  cash: CashSummary;
  brokerage: BrokerageState;
  snapshots: Snapshot[];
  currency: string;
  perUsd: number;
  /** Today and yesterday in Melbourne, YYYY-MM-DD. */
  today: string;
  yesterday: string;
  coming: DeskEvent[];
  order: StockOrder;
}

const pctOf = (move: number, now: number) => {
  const before = now - move;
  return before !== 0 ? (move / Math.abs(before)) * 100 : null;
};

type Draft = Omit<DeskRow, "movePct"> & { valueUsd: number; moveUsd: number | null };

function cryptoRows(p: Portfolio): Draft[] {
  const groups = new Map<string, Draft>();
  const add = (id: string, base: Pick<Draft, "kind" | "name"> & Partial<Draft>, h: Portfolio["holdings"][number]) => {
    const g = groups.get(id) ?? { id, value: 0, move: null, valueUsd: 0, moveUsd: null, parts: [], ...base };
    g.valueUsd += h.value;
    if (h.change24hAbs != null) g.moveUsd = (g.moveUsd ?? 0) + h.change24hAbs;
    g.parts!.push({ symbol: h.symbol, wallet: h.walletLabel, chain: h.chain, kind: h.kind, protocol: h.protocol, qty: h.quantity, value: h.value });
    groups.set(id, g);
    return g;
  };
  for (const h of p.holdings) {
    if (h.kind === "loan" || h.value < 0) add("debt", { kind: "debt", name: "Loans" }, h);
    else if (h.symbol === BOT_SYMBOL) add("bot", { kind: "bot", name: "Trading bot" }, h);
    else {
      const symbol = coinOf(h.symbol);
      const g = add(`crypto:${symbol}`, { kind: isStablecoin(symbol) ? "stables" : "asset", market: "crypto", symbol, chartable: true, name: symbol }, h);
      // The coin itself names the line; a wrapped version only does if it's all there is.
      if (h.symbol.toUpperCase() === symbol || g.name === symbol) {
        g.name = h.name || symbol;
        g.iconUrl = h.iconUrl;
      }
    }
  }
  for (const g of groups.values()) {
    if (g.kind !== "asset" && g.kind !== "stables") continue;
    const same = new Set(g.parts!.map((x) => x.symbol.toUpperCase())).size === 1;
    g.qty = same ? g.parts!.reduce((a, x) => a + x.qty, 0) : null;
  }
  return [...groups.values()];
}

function stockRows(b: BrokerageState): Draft[] {
  return (b.data?.positions ?? []).map((p) => {
    const cost = p.avgUsd == null ? null : p.avgUsd * p.qty;
    return {
      id: `stock:${p.symbol}`, kind: "asset", market: "stock", symbol: p.symbol, name: p.name || p.symbol, chartable: p.chartable, etf: isEtf(p),
      value: 0, move: null, valueUsd: p.valueUsd, moveUsd: p.dayChangeUsd, qty: p.qty, avgUsd: p.avgUsd,
      gain: cost == null ? null : p.valueUsd - cost,
      gainPct: cost && cost > 0 ? (p.valueUsd / cost - 1) * 100 : null,
    };
  });
}

/** The one or two assets that explain more than half of the day's move, biggest first. */
export function topMovers(rows: { name: string; move: number | null }[], total: number): string[] {
  const same = rows.filter((r) => r.move != null && Math.sign(r.move) === Math.sign(total)).sort((a, b) => Math.abs(b.move!) - Math.abs(a.move!));
  const all = same.reduce((a, r) => a + Math.abs(r.move!), 0);
  if (!all) return [];
  const [a, b] = same;
  if (Math.abs(a.move!) / all > 0.5) return [a.name];
  return b && (Math.abs(a.move!) + Math.abs(b.move!)) / all > 0.5 ? [a.name, b.name] : [];
}

export function buildOverview(x: OverviewInput): DeskOverview {
  const { crypto, cash, brokerage, perUsd } = x;
  const drafts = [...stockRows(brokerage), ...cryptoRows(crypto)];

  const mine = drafts.filter((d) => d.kind === "asset" || d.kind === "stables");
  const small = mine.filter(isSmall);
  const shown = (kind: DeskRow["kind"]) => mine.filter((d) => d.kind === kind && !isSmall(d)).sort((a, b) => b.valueUsd - a.valueUsd);
  const rest = [...shown("stables"), ...["bot", "debt"].flatMap((k) => drafts.filter((d) => d.kind === k))];

  const brokerageCash = brokerage.data?.cashUsd ?? 0;
  const cashUsd = cash.totalUsd + brokerageCash;
  const lines: Draft[] = [...shown("asset")];
  if (small.length) {
    const moves = small.flatMap((d) => (d.moveUsd == null ? [] : [d.moveUsd]));
    lines.push({
      id: "small", kind: "small", name: "Small coins", value: 0, move: null,
      valueUsd: small.reduce((a, d) => a + d.valueUsd, 0),
      moveUsd: moves.length ? moves.reduce((a, b) => a + b, 0) : null,
      parts: small.flatMap((d) => d.parts ?? []),
    });
  }
  if (cash.accounts.length || brokerageCash) {
    lines.push({ id: "cash", kind: "cash", name: "Cash", value: 0, move: null, valueUsd: cashUsd, moveUsd: null });
  }
  lines.push(...rest);

  const rows: DeskRow[] = lines.map(({ valueUsd, moveUsd, ...d }) => ({
    ...d,
    value: valueUsd * perUsd,
    move: moveUsd == null ? null : moveUsd * perUsd,
    movePct: moveUsd == null ? null : pctOf(moveUsd, valueUsd),
    ...(d.gain == null ? {} : { gain: d.gain * perUsd }),
    ...(d.parts ? { parts: d.parts.map((p) => ({ ...p, value: p.value * perUsd })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value)) } : {}),
  }));

  const totals = cryptoTotals(crypto.holdings);
  const stocksUsd = brokerage.data?.totalUsd ?? 0;
  const netUsd = totals.net + cash.totalUsd + stocksUsd;
  const stockMove = (brokerage.data?.positions ?? []).reduce((a, p) => a + (p.dayChangeUsd ?? 0), 0);
  const moveUsd = totals.change24h + stockMove;

  const usdOf = (kind: DeskRow["kind"]) => drafts.filter((d) => d.kind === kind).reduce((a, d) => a + d.valueUsd, 0);
  const market = (m: "stock" | "crypto") => drafts.filter((d) => d.kind === "asset" && d.market === m).reduce((a, d) => a + d.valueUsd, 0);
  const split: [DeskClass["key"], string, number][] = [
    ["stocks", "Stocks", market("stock")],
    ["crypto", "Crypto", market("crypto")],
    ["cash", usdOf("stables") > 0 ? "Cash and stablecoins" : "Cash", Math.max(cashUsd, 0) + usdOf("stables")],
    ["bot", "Trading bot", usdOf("bot")],
  ];
  const owned = split.reduce((a, [, , v]) => a + Math.max(v, 0), 0);

  const history = x.snapshots.map((s) => {
    const usdPer = s.rates[x.currency];
    const k = usdPer ? 1 / usdPer : perUsd;
    return { t: s.t, date: s.date, total: s.total * k, crypto: s.crypto * k, stocks: (s.stocks ?? 0) * k, cash: s.cash * k, partial: s.partial };
  });
  const prev = [...history].reverse().find((p) => p.date < x.today);
  // The day Schwab is first connected isn't a gain, so compare without stocks.
  const prevHadStocks = prev && x.snapshots.find((s) => s.date === prev.date)?.stocks != null;
  const change = prev ? (netUsd - (prevHadStocks ? 0 : stocksUsd)) * perUsd - prev.total : 0;

  const notices: string[] = [];
  if (crypto.demo) notices.push("The crypto numbers are placeholders until your wallets are set up.");
  const failed = crypto.sources.filter((s) => !s.ok).map((s) => s.label);
  if (failed.length) notices.push(`${failed.join(", ")} didn't load, so the total is too low for now.`);
  notices.push(...olderCopies(crypto));
  if (cash.error) notices.push(`Some cash is missing from the total: ${cash.error}.`);
  if (brokerage.status === "expired") notices.push("Your Schwab sign-in has run out, so stock values are from the last time it worked.");
  if (brokerage.status === "error") notices.push("Schwab isn't responding, so stock values are from the last time it worked.");

  return {
    currency: x.currency,
    updatedAt: crypto.updatedAt,
    demo: crypto.demo,
    net: netUsd * perUsd,
    move: moveUsd * perUsd,
    movePct: pctOf(moveUsd, netUsd),
    movers: topMovers(rows, moveUsd),
    since: prev
      ? { label: prev.date === x.yesterday ? "yesterday" : prev.date, change, pct: prev.total !== 0 ? (change / Math.abs(prev.total)) * 100 : null, partial: prev.partial }
      : null,
    classes: split.filter(([, , v]) => v > 0).map(([key, label, v]) => ({ key, label, value: v * perUsd, pct: (v / owned) * 100 })),
    rows,
    order: x.order,
    history,
    cash: [
      ...cash.accounts.map((a) => ({ id: a.id, name: [a.bank, a.name].filter(Boolean).join(", "), currency: a.currency, amount: a.amount, value: a.valueUsd == null ? null : a.valueUsd * perUsd })),
      ...(brokerageCash ? [{ id: "schwab", name: "Schwab", currency: "USD", amount: brokerageCash, value: brokerageCash * perUsd }] : []),
    ],
    notices,
    schwab: brokerage.status,
    coming: x.coming,
  };
}
