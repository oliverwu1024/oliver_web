import { expect, it } from "vitest";
import type { Holding, Portfolio } from "@/lib/portfolio/types";
import { cryptoHistory } from "./crypto-history";

const DAY = 864e5;
const NOW = 100 * DAY;
const hold = (value: number, kind: Holding["kind"]) => ({ value, kind }) as Holding;
const p = (holdings: Holding[], o: Partial<Portfolio> = {}): Portfolio => ({ holdings, history: [], range: "1m", sources: [], demo: false, updatedAt: NOW, ...o });
const snap = (daysAgo: number, crypto: number, partial = false) => ({ date: "", t: NOW - daysAgo * DAY, crypto, cash: 5000, stocks: 1, total: crypto + 5001, partial, rates: {} });

it("ends at the page's own total: wallets, DeFi and the bot, less loans", () => {
  const line = cryptoHistory(p([hold(98, "wallet"), hold(368, "deposit"), hold(-20, "loan")]), [snap(2, 1000), snap(1, 450)], "USD", 1);
  expect(line.map((x) => x.v)).toEqual([1000, 450, 446]);
});

it("keeps to the period, and leaves out incomplete days", () => {
  const line = cryptoHistory(p([hold(10, "wallet")], { range: "1w" }), [snap(8, 1), snap(6, 2), snap(3, 0, true)], "USD", 1);
  expect(line.map((x) => x.v)).toEqual([2, 10]);
});
