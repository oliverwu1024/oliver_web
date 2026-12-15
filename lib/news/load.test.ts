import { expect, it } from "vitest";
import { headlinesForAi } from "./load";
import type { NewsItem } from "./rss";

const many = (topic: NewsItem["topic"], n: number, assets: string[] = []) =>
  Array.from({ length: n }, (_, i): NewsItem => ({ title: `${topic} ${i}`, url: "https://a.com", source: "A", time: 0, summary: "", topic, assets }));
const stocks = (list: { headline: string }[]) => list.filter((h) => h.headline.startsWith("markets")).length;

it("keeps room for stock news when crypto sites publish far more", () => {
  const flood = [...many("crypto", 50, ["BTC"]), ...many("markets", 12, ["VOO"]), ...many("crypto", 50), ...many("markets", 12)];
  expect(headlinesForAi(flood, 0.75)).toHaveLength(26);
  expect(stocks(headlinesForAi(flood, 0.75))).toBe(20); // 11 of 14 about your assets, 9 of 12 general
  expect(stocks(headlinesForAi(flood, 0.25))).toBe(7);
});

it("fills the space when one side is short", () => {
  expect(headlinesForAi([...many("crypto", 50), ...many("markets", 1)], 0.75)).toHaveLength(12);
  expect(headlinesForAi(many("markets", 3), 0)).toHaveLength(3);
});
