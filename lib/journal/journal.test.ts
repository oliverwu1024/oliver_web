import { describe, expect, it } from "vitest";
import { costBasis, parseBuy, sinceBuyPct, type Buy } from "./journal";
import { addWatch, MAX_WATCH_STOCKS, type WatchItem } from "./watchlist";

const raw = { market: "crypto", symbol: "btc", date: "2026-12-01", qty: "0.5", price: "40,000", fees: "", currency: "USD", thesis: " cheap " };
const buy = (o: Partial<Buy>): Buy => ({
  id: "1", date: "2026-12-01", market: "crypto", symbol: "BTC", qty: 1, price: 100, fees: 0, currency: "USD", usdRate: 1, thesis: "", createdAt: 0, ...o,
});

describe("parseBuy", () => {
  it("cleans valid input and logs wrapped tokens as the underlying", () => {
    expect(parseBuy(raw, "2026-12-15")).toEqual({
      market: "crypto", symbol: "BTC", date: "2026-12-01", qty: 0.5, price: 40000, fees: 0, currency: "USD", thesis: "cheap",
    });
    expect(parseBuy({ ...raw, symbol: "weth" }, "2026-12-15")).toMatchObject({ symbol: "ETH" });
  });

  it.each([
    [{ symbol: "USDC" }], [{ symbol: "../x" }], [{ symbol: "%zz" }], [{ market: "fx" }], [{ date: "2026-12-16" }], [{ date: "2026-02-31" }],
    [{ date: "yesterday" }], [{ qty: "0" }], [{ qty: "-1" }], [{ qty: "" }], [{ price: "abc" }], [{ fees: "-2" }], [{ currency: "XXX" }],
  ])("rejects %o", (bad) => {
    expect(typeof parseBuy({ ...raw, ...bad }, "2026-12-15")).toBe("string");
  });
});

describe("costBasis", () => {
  it("weights by quantity, includes fees and converts at the buy's own rate", () => {
    const rows = costBasis([buy({ qty: 1, price: 100, fees: 10 }), buy({ qty: 3, price: 100, currency: "AUD", usdRate: 0.5 })], { "crypto:BTC": 130 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ qty: 4, costUsd: 260, avgUsd: 65, valueUsd: 520, pnlUsd: 260, pnlPct: 100 });
  });

  it("keeps a coin and a stock with the same ticker apart, and missing prices unknown", () => {
    const rows = costBasis([buy({ symbol: "COIN" }), buy({ symbol: "COIN", market: "stock" })], { "stock:COIN": 50 });
    expect(rows.map((r) => [r.id, r.pnlPct]).sort()).toEqual([["crypto:COIN", null], ["stock:COIN", -50]]);
  });

  it("measures one buy since purchase", () => {
    expect(sinceBuyPct(buy({ fees: 100 }), 100)).toBeCloseTo(-50);
    expect(sinceBuyPct(buy({}), undefined)).toBeNull();
  });
});

describe("watchlist", () => {
  it("adds, refuses duplicates (including aliases) and caps stocks", () => {
    const one = addWatch([], "crypto", "eth", 1) as WatchItem[];
    expect(one).toEqual([{ market: "crypto", symbol: "ETH", addedAt: 1 }]);
    expect(typeof addWatch(one, "crypto", "stETH")).toBe("string");
    let list: WatchItem[] | string = [];
    for (let i = 0; i < MAX_WATCH_STOCKS; i++) list = addWatch(list as WatchItem[], "stock", `AA${i}`);
    expect(list).toHaveLength(MAX_WATCH_STOCKS);
    expect(typeof addWatch(list as WatchItem[], "stock", "ZZZ")).toBe("string");
    expect(addWatch(list as WatchItem[], "crypto", "BTC")).toHaveLength(MAX_WATCH_STOCKS + 1);
  });
});
