import { expect, it } from "vitest";
import { arrange, buttons, NO_ORDER, parseList } from "./stock-order";

// Made-up tickers: the real list is private and this code isn't.
const row = (symbol: string, value: number, etf = false, name = symbol, chartable = true) => ({ symbol, name, value, etf, chartable });
const rows = [row("AAA", 10), row("FFF", 90, true), row("BBB", 50), row("GGG", 20, true), row("P1", 5, false, "ACMEWORKS PRIVATE SHARES", false), row("CCC", 70)];
const order = { companies: ["BBB", "ACMEWORKS", "AAA"], etfs: ["GGG", "ZZZ"] };
const names = (x: ReturnType<typeof arrange>) => [x.companies, x.etfs].map((l) => l.map((r) => r.symbol));

it("reads a pasted list, however it is split up", () => {
  expect(parseList("brk.b\n AAA \nbrk/b, ccc  <b>\n\n")).toEqual(["BRK.B", "AAA", "CCC"]);
  expect(parseList("")).toEqual([]);
});

it("lists each part in the owner's order, then the rest by value, losing nothing", () => {
  expect(names(arrange(rows, order))).toEqual([["BBB", "P1", "AAA", "CCC"], ["GGG", "FFF"]]);
  expect(names(arrange(rows, NO_ORDER))).toEqual([["CCC", "BBB", "AAA", "P1"], ["FFF", "GGG"]]);
  // The owner's list decides what is an ETF when Schwab says otherwise.
  expect(names(arrange(rows, { companies: ["FFF"], etfs: ["AAA"] }))).toEqual([["FFF", "CCC", "BBB", "P1"], ["AAA", "GGG"]]);
});

it("puts ETFs first on the buy page, and only what can be bought", () => {
  expect(buttons(rows, ["WWW", "AAA"], order, (s) => /^[A-Z]{1,5}$/.test(s))).toEqual(["GGG", "ZZZ", "FFF", "BBB", "AAA", "CCC", "WWW"]);
});
