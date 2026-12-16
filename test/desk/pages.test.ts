import { describe, expect, it } from "vitest";
import { held } from "@/desk/pages/Bot";
import { splitBy } from "@/desk/pages/Cash";
import { coinHref, groupHoldings } from "@/desk/pages/Crypto";
import { assetHref, parseAsset } from "@/desk/store";
import { afterBuying } from "@/desk/pages/Buy";
import { homeOf } from "@/desk/pages/Overview";
import { pickStories, splitStories } from "@/desk/pages/News";
import type { DeskRow, DeskStory } from "@/lib/desk/types";
import type { CashRow } from "@/lib/portfolio/cash-shared";
import type { Holding } from "@/lib/portfolio/types";

it("reads asset addresses and rejects anything else", () => {
  expect(parseAsset("crypto:btc")).toEqual({ market: "crypto", symbol: "BTC" });
  expect(parseAsset("stock:BRK.B")).toEqual({ market: "stock", symbol: "BRK.B" });
  for (const bad of [null, "", "BTC", "bond:X", "crypto:", "crypto:<script>", "stock:A B"]) expect(parseAsset(bad)).toBeNull();
});

it("splits cash so shares add up to 100, leaving out overdrafts and unknown rates", () => {
  const a = (bank: string, valueUsd: number | null) => ({ bank, valueUsd, type: "Savings", currency: "AUD" }) as CashRow;
  const s = splitBy([a("A", 100), a("B", 250), a("A", 150), a("C", -50), a("D", null)], "bank");
  expect(s.map((x) => [x.name, x.pct])).toEqual([["A", 50], ["B", 50]]);
  expect(splitBy([], "bank")).toEqual([]);
});

it("groups holdings by what you own, not what you owe", () => {
  const h = (symbol: string, value: number) => ({ symbol, value, chain: "base", walletLabel: "W", kind: value < 0 ? "loan" : "wallet" }) as Holding;
  expect(groupHoldings([h("ETH", 75), h("BTC", 25), h("USDC", -40)], "asset")).toEqual([{ name: "ETH", value: 75, pct: 75 }, { name: "BTC", value: 25, pct: 25 }]);
  const many = groupHoldings(Array.from({ length: 12 }, (_, i) => h(`T${i}`, 10)), "asset");
  expect(many).toHaveLength(9);
  expect(many.at(-1)).toMatchObject({ name: "Everything else", value: 40 });
  expect(many.reduce((a, g) => a + g.pct, 0)).toBeCloseTo(100);
});

describe("news", () => {
  const s = (url: string, topic: "crypto" | "markets", ...assets: string[]) => ({ url, topic, assets, title: url, source: "", time: 0, summary: "" }) as DeskStory;
  const d = { assets: ["VOO", "BTC"], stories: [s("1", "crypto", "BTC"), s("2", "crypto", "BTC"), s("3", "markets", "VOO"), s("4", "markets")] };
  const urls = (...a: [Parameters<typeof pickStories>[1], string | null]) => pickStories(d, ...a).map((x) => x.url);
  it("takes turns between assets, or shows one, or a topic", () => {
    expect(urls("mine", null)).toEqual(["1", "3", "2"]);
    expect(urls("mine", "BTC")).toEqual(["1", "2"]);
    expect(urls("markets", null)).toEqual(["3", "4"]);
  });
});

it("leads the news with different assets that have a summary, then lists the rest newest first", () => {
  const n = (url: string, time: number, a: string, summary = "x") => ({ url, time, assets: a ? [a] : [], summary }) as DeskStory;
  const all = [n("1", 9, "SPCX"), n("2", 8, "SPCX"), n("3", 5, "QQQ"), n("4", 7, "VOO", ""), n("5", 6, "BTC")];
  const { leads, rest } = splitStories(all);
  expect(leads.map((s) => s.url)).toEqual(["1", "3", "5"]);
  expect(rest.map((s) => s.url)).toEqual(["2", "4"]);
  expect(splitStories(all.slice(0, 2)).leads).toHaveLength(2);
});

it("says how long a trade was held", () => {
  expect([20_000, 45 * 60_000, 125 * 60_000, 72 * 36e5].map(held)).toEqual(["under a minute", "45 min", "2 hr 5 min", "3.0 days"]);
});

it("opens each thing in the one place it lives", () => {
  expect(assetHref("stock:BRK.B")).toBe("/desk?page=buy&symbol=BRK.B");
  expect(assetHref("crypto:btc")).toBe("/desk?page=crypto&a=crypto%3ABTC");
  expect(assetHref("bond:X")).toBe("/desk");
  expect(["BTC", "cbBTC", "USDC", "a b"].map(coinHref)).toEqual([assetHref("crypto:BTC"), assetHref("crypto:BTC"), null, null]);
  const home = (r: object) => homeOf(r as DeskRow).replace("/desk?page=", "");
  expect(home({ kind: "asset", market: "stock", id: "stock:VOO", chartable: true })).toBe("buy&symbol=VOO");
  expect(home({ kind: "asset", market: "stock", id: "stock:A BOND", chartable: false })).toBe("orders");
  expect(home({ kind: "asset", market: "crypto", id: "crypto:ETH", chartable: true })).toBe("crypto&a=crypto%3AETH");
  expect((["cash", "bot", "stables", "debt"] as const).map((kind) => home({ kind }))).toEqual(["cash", "bot", "crypto", "crypto"]);
  expect([["Schwab"], ["Schwab", "Main"]].map((w) => home({ kind: "small", parts: w.map((wallet) => ({ wallet })) }))).toEqual(["orders", "crypto"]);
});

it("works out what an order changes", () => {
  const info = { symbol: "AAA", held: { shares: 2, avgUsd: 40, valueUsd: 100 }, portfolioUsd: 1000, targetPct: 20 } as Parameters<typeof afterBuying>[0];
  expect(afterBuying(info, 2, 100).map((x) => x[1])).toEqual(["4", "$45.00", "20.0%, target 20%"]);
  expect(afterBuying({ ...info, held: null, targetPct: null }, 2, 100).map((x) => x[1])).toEqual(["2", "$50.00", "10.0%"]);
  expect(afterBuying({ ...info, held: { shares: 1, avgUsd: null, valueUsd: 9 }, portfolioUsd: 0 }, 1, 9).map((x) => x[1])).toEqual(["2", "Unknown", "Unknown, target 20%"]);
});
