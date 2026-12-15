import { describe, expect, it } from "vitest";
import { headlinesForAi } from "./load";
import { isEtf, stockWeights } from "./weights";
import { fairShare, parseGoogleNews, type NewsItem } from "./rss";

let t = 1000;
const many = (topic: NewsItem["topic"], n: number, assets: string[] = [], o: Partial<NewsItem> = {}) =>
  Array.from({ length: n }, (_, i): NewsItem => ({ title: `${assets[0] ?? topic} ${i}`, url: "https://a.com", source: "A", time: t--, summary: "", topic, assets, ...o }));
const tags = (list: { yourAssets?: string[] }[]) => list.flatMap((h) => h.yourAssets ?? []);

describe("fairShare", () => {
  it("gives every asset a turn before anything repeats", () => {
    const items = [...many("markets", 40, ["VOO"]), ...many("markets", 40, ["QQQ"]), ...many("markets", 2, ["SCHD"]), ...many("markets", 1, ["KO"])];
    expect(fairShare(items, 4).map((n) => n.title)).toEqual(["VOO 0", "QQQ 0", "SCHD 0", "KO 0"]);
    expect(fairShare(items, 9).map((n) => n.assets[0])).toEqual(["VOO", "QQQ", "SCHD", "KO", "VOO", "QQQ", "SCHD", "VOO", "QQQ"]);
  });
  it("counts a story about two assets once, and stops when there is nothing left", () => {
    const shared = many("markets", 1, ["VOO", "QQQ"]);
    expect(fairShare([...shared, ...many("markets", 1, ["QQQ"])], 10)).toHaveLength(2);
    expect(fairShare([], 5)).toEqual([]);
  });
});

describe("headlines for Claude", () => {
  it("splits evenly even when crypto and one ETF publish far more", () => {
    const flood = [...many("crypto", 60, ["BTC"]), ...many("markets", 60, ["VOO"]), ...many("markets", 2, ["KO"]), ...many("crypto", 2, ["SOL"]), ...many("crypto", 50), ...many("markets", 50)];
    const out = headlinesForAi(flood);
    expect(out).toHaveLength(34);
    const count = (a: string) => tags(out).filter((x) => x === a).length;
    expect([count("VOO"), count("KO"), count("BTC"), count("SOL")]).toEqual([10, 2, 10, 2]);
  });
  it("gives ETFs their percentage and companies equal room, whatever is held of each", () => {
    const held = [{ symbol: "VOO", valueUsd: 5000, etf: true }, { symbol: "BIG", valueUsd: 4900, etf: false }, { symbol: "TINY", valueUsd: 100, etf: false }];
    const names = ["VOO", "BIG", "TINY", "QQQ"].map((symbol) => ({ symbol, name: symbol }));
    const weights = stockWeights(held, names);
    expect(Object.fromEntries(weights)).toEqual({ VOO: 0.5, BIG: 0.25, TINY: 0.25 });
    const flood = [...names.flatMap((n) => many("markets", 30, [n.symbol])), ...many("crypto", 60, ["BTC"])];
    const got = tags(headlinesForAi(flood, 0.5, weights));
    // QQQ is only watched, so it has no percentage: one story.
    expect(["VOO", "BIG", "TINY", "QQQ", "BTC"].map((a) => got.filter((x) => x === a).length)).toEqual([5, 3, 3, 1, 12]);
  });
  it("falls back to equal turns with no holdings, and knows a fund when it sees one", () => {
    expect(stockWeights([], [{ symbol: "VOO", name: "x" }]).size).toBe(0);
    expect([{ symbol: "ZZZ", name: "Z", assetType: "COLLECTIVE_INVESTMENT" }, { symbol: "VOO", name: "VOO" }, { symbol: "SMH", name: "VanEck Semiconductor ETF" }, { symbol: "NTRS", name: "Northern Trust", assetType: "EQUITY" }].map(isEtf)).toEqual([true, true, true, false]);
  });
  it("fills the space when one side is short, and leaves out display-only stories", () => {
    expect(headlinesForAi([...many("crypto", 50), ...many("markets", 1)])).toHaveLength(10);
    expect(headlinesForAi(many("crypto", 5, ["HYPE"], { displayOnly: true }))).toEqual([]);
  });
});

it("reads Google News: real publisher, no converter pages, display only", () => {
  const item = (title: string, source: string) =>
    `<item><title>${title} - ${source}</title><link>https://news.google.com/x</link><pubDate>Tue, 15 Dec 2026 02:30:00 GMT</pubDate><source url="https://b.com">${source}</source></item>`;
  const xml = item("HYPE rises - again", "BeInCrypto") + item("10 HYPE to USDC Live Exchange Rate", "Bleap") + item("Hyperliquid Live Price, News", "Yahoo");
  expect(parseGoogleNews(xml, "HYPE")).toMatchObject([{ title: "HYPE rises - again", source: "BeInCrypto", assets: ["HYPE"], displayOnly: true }]);
});
