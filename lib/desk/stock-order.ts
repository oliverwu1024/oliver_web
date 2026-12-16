/**
 * The owner's own order for their stocks, in two parts. It is saved with their
 * other private data, because it says what they hold and this code is public.
 */
export interface StockOrder {
  companies: string[];
  etfs: string[];
}

export const NO_ORDER: StockOrder = { companies: [], etfs: [] };
const MOST = 100;

/** One per line, or with spaces or commas between them. Anything that can't be a name is dropped. */
export const parseList = (text: string): string[] =>
  [...new Set(text.toUpperCase().split(/[\s,]+/).map((s) => s.replace("/", ".")).filter((s) => /^[A-Z0-9][A-Z0-9.\-]{0,19}$/.test(s)))].slice(0, MOST);

interface Row {
  symbol: string;
  name: string;
  value: number;
  etf: boolean;
}

/**
 * The place of a row in a list: by ticker, by a long word from its name, or by a
 * name its ticker starts, like ACM for "ACMEWORKS". -1 when it isn't there.
 */
function place(list: string[], r: { symbol: string; name: string }): number {
  const exact = list.indexOf(r.symbol.toUpperCase());
  if (exact >= 0) return exact;
  const words = r.name.toUpperCase().split(/[^A-Z0-9]+/);
  const ticker = r.symbol.toUpperCase();
  return list.findIndex((s) => s.length > 6 && (words.includes(s) || (ticker.length >= 3 && s.startsWith(ticker))));
}

/** Companies and ETFs, each in the owner's order, and then the rest by value. */
export function arrange<R extends Row>(rows: R[], order: StockOrder): { companies: R[]; etfs: R[] } {
  const part = (mine: string[], other: string[], etf: boolean) =>
    rows
      .map((r) => ({ r, at: place(mine, r) }))
      .filter(({ r, at }) => at >= 0 || (r.etf === etf && place(other, r) < 0))
      .sort((a, b) => (a.at < 0 ? MOST : a.at) - (b.at < 0 ? MOST : b.at) || b.r.value - a.r.value)
      .map(({ r }) => r);
  const companies = part(order.companies, order.etfs, false);
  return { companies, etfs: part(order.etfs, order.companies, true).filter((r) => !companies.includes(r)) };
}

/** The quick buttons on the buy page: ETFs, then companies, then anything else owned or watched. */
export function buttons(rows: (Row & { chartable: boolean })[], watching: string[], order: StockOrder, canBuy: (s: string) => boolean): string[] {
  const { companies, etfs } = arrange(rows, order);
  const symbols = (list: string[], held: typeof rows) => {
    const named = list.map((s) => held.find((r) => place([s], r) === 0)).map((r, i) => (r ? (r.chartable ? r.symbol : "") : list[i]));
    return [...named, ...held.filter((r) => r.chartable).map((r) => r.symbol)];
  };
  return [...new Set([...symbols(order.etfs, etfs), ...symbols(order.companies, companies), ...watching])].filter(canBuy);
}
