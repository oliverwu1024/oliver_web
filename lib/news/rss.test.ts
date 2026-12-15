import { describe, expect, it } from "vitest";
import { mentions, mergeNews, parseRss, type NewsItem } from "./rss";

const now = Date.parse("2026-12-15T05:00:00Z");
const item = (title: string, link: string, date = "Tue, 15 Dec 2026 04:00:00 GMT", desc = "") =>
  `<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate><description>${desc}</description></item>`;

describe("parseRss", () => {
  it("reads CDATA, entities and embedded HTML as plain text, and strips trackers", () => {
    const [n] = parseRss(
      item("<![CDATA[CFTC&#8217;s rule &amp; more]]>", "<![CDATA[https://a.com/x?utm_source=rss&id=1]]>", undefined, "<![CDATA[<p><img src='x'>Hello <b>world</b></p>]]>"),
      "A", "crypto",
    );
    expect(n).toMatchObject({ title: "CFTC’s rule & more", url: "https://a.com/x?id=1", summary: "Hello world", source: "A" });
  });

  it("drops unsafe links, undated items and double-encoded markup", () => {
    expect(parseRss(item("x", "javascript:alert(1)") + item("y", "https://a.com", "soon") + item("", "https://a.com"), "A", "crypto")).toEqual([]);
    expect(parseRss(item("&lt;script&gt;alert(1)&lt;/script&gt; hi", "https://a.com"), "A", "crypto")[0].title).toBe("alert(1) hi");
    expect(parseRss("<html>blocked</html>", "A", "crypto")).toEqual([]);
  });
});

describe("mentions", () => {
  const coin = (symbol: string, name?: string) => ({ market: "crypto" as const, symbol, name });
  it.each([
    ["Bitcoin slides again", "BTC", true],
    ["Optimism fades on Wall Street as optimism wanes", "OP", true],
    ["Traders lose optimism", "OP", false],
    ["OP-ED: why rates matter", "OP", false],
    ["Solar stocks climb", "SOL", false],
    ["SOL, ETH fall", "SOL", true],
    ["Etherscan servers breached", "ETH", false],
  ])("%s → %s: %s", (text, symbol, want) => expect(mentions(text, coin(symbol))).toBe(want));
  it("uses the wallet's name for unknown coins", () => {
    expect(mentions("Ondo Finance grows", coin("ONDO", "Ondo"))).toBe(true);
    expect(mentions("C++ (a+b", coin("A.B", "a+b)"))).toBe(false); // special characters are literal
  });
});

it("merges duplicates, keeps every tag, drops old stories, newest first", () => {
  const n = (title: string, hoursAgo: number, assets: string[] = []): NewsItem => ({
    title, url: `https://a.com/${hoursAgo}`, source: "A", time: now - hoursAgo * 3_600_000, summary: "", topic: "markets", assets,
  });
  const out = mergeNews(
    [[n("Nvidia drops", 5, ["NVDA"]), n("Old", 100)], [n("Nvidia Drops!", 4, ["VOO"]), n("Bitcoin up", 1)]],
    [{ market: "crypto", symbol: "BTC" }], now, 72,
  );
  expect(out.map((x) => [x.title, x.assets])).toEqual([["Bitcoin up", ["BTC"]], ["Nvidia drops", ["NVDA", "VOO"]]]);
});
