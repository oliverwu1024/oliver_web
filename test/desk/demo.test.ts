import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { change, read } from "@/desk/source";
import { assetHref, href, send } from "@/desk/store";
import { BRIEF_KINDS } from "@/lib/ai/briefs-shared";
import type { DeskAsset, DeskBot, DeskBriefs, DeskCash, DeskCrypto, DeskJournal, DeskMarkets, DeskOverview, DeskRadar, DeskStocks, DeskStocksHistory } from "@/lib/desk/types";
import { CHART_RANGES, INTERVALS } from "@/lib/market/types";

const at = (pathname: string) => vi.stubGlobal("window", { location: { pathname } });
const request = vi.fn(async () => new Response("{}"));
beforeEach(() => {
  request.mockClear();
  vi.stubGlobal("fetch", request);
  at("/demo");
});
afterEach(() => void vi.useRealTimers());

const SYMBOLS = ["stock:VT", "stock:VGT", "stock:MSFT", "stock:NVDA", "stock:JNJ", "crypto:BTC", "crypto:ETH", "crypto:SOL", "crypto:LINK", "crypto:USDC", "stock:BND", "stock:UNP", "crypto:ADA"].map((s) => s.split(":"));
const order = { symbol: "VT", type: "MARKET", by: "usd", size: "50", limit: "", stop: "", duration: "GTC", when: "now", runAt: "", maxPrice: "", reason: "" };

/** The demo's one request: public prices and headlines, without the visitor's cookies. */
const PUBLIC = ["/api/demo/market", { credentials: "omit" }];
const onlyPublic = () => {
  for (const call of request.mock.calls as unknown[][]) expect(call).toEqual(PUBLIC);
  expect(request.mock.calls.length).toBeLessThanOrEqual(1);
};

describe("the public demo never asks for real data", () => {
  it("answers every page, asking only for public prices", async () => {
    const keys = ["overview", "ideas", "news", "radar", "stocks", "stocks-history", "briefs", "briefs?id=demo-1", "cash", "journal", "alerts", "bot", "markets", "news?all=1", ...["1w", "1m", "3m", "1y"].map((r) => `crypto?range=${r}`)];
    for (const [market, symbol] of SYMBOLS) {
      keys.push(`news?market=${market}&symbol=${symbol}`, `orders?symbol=${symbol}`);
      for (const range of CHART_RANGES) keys.push(`asset?market=${market}&symbol=${symbol}&range=${range}`);
      for (const bars of INTERVALS) keys.push(`asset?market=${market}&symbol=${symbol}&range=1m&bars=${bars}`);
    }
    for (const k of keys) expect(await read(k), k).toBeTruthy();
    onlyPublic();
  });

  it("shows an error for anything it doesn't have, and still asks nobody", async () => {
    for (const k of ["check", "would-alert", "snapshot", "briefs?id=x", "asset?market=stock&symbol=VOO", ""]) await expect(read(k), k).rejects.toThrow();
    onlyPublic();
  });

  it("sends no change anywhere, including an order", async () => {
    for (const path of ["act/watch", "act/ask", "act/brief", "act/targets", "act/alert", "snapshot", "/api/portfolio/refresh", "anything"]) expect(await send(path, {}), path).toMatchObject({ ok: false });
    expect(await change("orders", { do: "review", order })).toMatchObject({ step: "review", ticket: { draft: { symbol: "VT" } } });
    expect(await change("orders", { do: "confirm", id: "demo" })).toMatchObject({ done: true, message: expect.stringContaining("No order was sent") });
    onlyPublic();
  });

  it("has only one door to the server, and it is the one that checks", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const asks = files("desk").filter((f) => /\.tsx?$/.test(f) && /\bfetch\(|XMLHttpRequest|sendBeacon|EventSource|WebSocket/.test(readFileSync(f, "utf8")));
    expect(asks).toEqual(["desk/source.ts"]);
    for (const f of files("app/demo")) expect(readFileSync(f, "utf8"), f).not.toMatch(/@\/lib\/|@\/auth|"use server"/);
  });
});

describe("the real desk is unchanged", () => {
  it("still asks the server, and links to itself", async () => {
    for (const path of ["/desk", "/demonstration", "/"]) {
      at(path);
      request.mockClear();
      await read("overview");
      expect(request, path).toHaveBeenCalledWith("/api/desk/overview");
      expect(assetHref("crypto:BTC")).toBe("/desk?page=crypto&a=crypto%3ABTC");
    }
  });

  it("links stay inside the demo there", () => {
    at("/demo");
    expect([href({}), href({ page: "buy" }), assetHref("nonsense")]).toEqual(["/demo", "/demo?page=buy", "/demo"]);
  });
});

describe("the sample portfolio adds up", () => {
  // Whatever the day: a weekday in trading hours, before the open, a weekend, and a change of clocks.
  it.each(["2026-12-17T16:00Z", "2026-12-17T03:00Z", "2026-12-20T12:00Z", "2027-03-14T15:00Z", "2027-01-01T00:00Z"])("on %s", async (now) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    vi.resetModules();
    const { answer } = await import("@/desk/demo/answers");
    const o = (await answer("overview")) as DeskOverview;
    const r = (await answer("radar")) as DeskRadar;
    const s = (await answer("stocks")) as DeskStocks;
    const c = (await answer("crypto?range=1m")) as DeskCrypto;
    const b = (await answer("briefs")) as DeskBriefs;

    expect(o.rows.reduce((n, x) => n + x.value, 0)).toBeCloseTo(o.net, 4);
    expect(Object.values(r.targets).reduce((a, x) => a + x, 0)).toBe(100);
    expect(r.totalUsd + r.debtUsd).toBeCloseTo(o.net, 4);
    expect(c.history.at(-1)!.t).toBe(Date.parse(now));
    expect(o.history.length).toBeGreaterThan(300);
    // The line arrives at today's total without a jump.
    expect(Math.abs(o.history.at(-1)!.total / o.net - 1)).toBeLessThan(0.04);
    expect(s.buying.times.length).toBeGreaterThan(0);
    const bot = ((await answer("bot")) as DeskBot).bot!;
    const cash = (await answer("cash")) as DeskCash;
    const journal = (await answer("journal")) as DeskJournal;
    const markets = (await answer("markets")) as DeskMarkets;
    expect(o.rows.find((x) => x.kind === "bot")!.value).toBeCloseTo(bot.accountUsd, 6);
    expect(o.rows.find((x) => x.kind === "cash")!.value).toBeCloseTo(cash.totalUsd + s.account!.cashUsd, 6);
    expect(bot.stats.count).toBeGreaterThan(10);
    expect(bot.accountUsd).toBeGreaterThan(500);
    expect(journal.buys.every((x) => x.date <= journal.today)).toBe(true);
    // Nobody sells, so nothing can be logged beyond what is held.
    for (const x of journal.costs) if (x.market === "stock") expect(x.qty, x.symbol).toBeLessThanOrEqual(s.positions.find((p) => p.symbol === x.symbol)!.qty);
    expect(s.orders.every((x) => x.placedAt < Date.parse(now))).toBe(true);
    for (const g of markets.groups) for (const i of g.items) expect(await answer(`asset?market=${g.market}&symbol=${i.symbol}`), i.symbol).toBeTruthy();
    expect(b.list.every((x) => BRIEF_KINDS.includes(x.kind))).toBe(true);
    expect(r.risk.volatilityPct).toBeGreaterThan(5);
    const days = ((await answer("stocks-history")) as DeskStocksHistory).points;
    expect(days.length).toBeGreaterThan(200);
    expect(days.every((d, i) => d.value > 0 && d.cost > 0 && (i === 0 || d.date > days[i - 1].date))).toBe(true);
    expect(days.at(-1)!.value).toBeCloseTo(s.positions.reduce((n, p) => n + p.value, 0), 0);

    for (const [market, symbol] of SYMBOLS) for (const bars of INTERVALS) {
      const a = (await answer(`asset?market=${market}&symbol=${symbol}&range=1y&bars=${bars}`)) as DeskAsset;
      expect(a.candles.at(-1)!.c, `${symbol} ${bars}`).toBeCloseTo(a.priceUsd, 6);
      a.candles.forEach((k, i) => {
        if (i && k.t <= a.candles[i - 1].t) throw new Error(`${symbol} ${bars}: bars out of order at ${k.t}`);
        if (!(k.l > 0 && k.l <= Math.min(k.o, k.c) && k.h >= Math.max(k.o, k.c))) throw new Error(`${symbol} ${bars}: impossible bar ${JSON.stringify(k)}`);
        if (k.t * 1000 > Date.parse(now)) throw new Error(`${symbol} ${bars}: a bar from the future`);
      });
    }
  });
});

describe("real prices and headlines", () => {
  const DAY = 86_400;
  const now = Date.parse("2026-12-17T16:00Z");
  const days = (n: number, price: number) => Array.from({ length: n }, (_, i) => {
    const t = Math.floor(now / 1000 / DAY) * DAY - (n - 1 - i) * DAY;
    const c = price * (1 + i / 1000);
    return [t, c, c * 1.01, c * 0.99, c, 1000];
  });
  const story = { title: "A real headline", url: "https://news.example/a", source: "Reuters", time: now - 3_600_000, summary: "", topic: "markets", assets: ["VT"] };
  const load = async (body: unknown) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    vi.resetModules();
    request.mockImplementation(async () => new Response(JSON.stringify(body)));
    return (await import("@/desk/source")).read; // the way the pages ask
  };
  afterEach(() => void request.mockImplementation(async () => new Response("{}")));

  it("uses them when the site has them, and makes up the rest", async () => {
    const answer = await load({ bars: { "stock:VT": days(800, 130) }, news: [story] });
    const vt = (await answer("asset?market=stock&symbol=VT&range=1y")) as DeskAsset;
    expect(vt).toMatchObject({ source: "real daily prices" });
    expect(vt.priceUsd).toBeCloseTo(130 * (1 + 799 / 1000), 6);
    expect(await answer("asset?market=stock&symbol=MSFT")).toMatchObject({ source: "sample data" });
    expect(await answer("news?market=stock&symbol=VT")).toEqual([expect.objectContaining({ title: "A real headline" })]);
    const s = (await answer("stocks")) as DeskStocks;
    expect(s.positions.find((p) => p.symbol === "VT")!.price).toBeCloseTo(vt.priceUsd, 6);
    onlyPublic();
  });

  it("leaves out anything that doesn't look right", async () => {
    const answer = await load({
      bars: { "stock:VT": [[1, 2, 3]], "stock:../x": days(10, 5), "stock:MSFT": [...days(5, 100)].reverse() },
      news: [{ ...story, url: "javascript:alert(1)" }, { ...story, title: "" }],
    });
    expect(await answer("asset?market=stock&symbol=VT")).toMatchObject({ source: "sample data" });
    expect(await answer("asset?market=stock&symbol=MSFT")).toMatchObject({ source: "sample data" });
    expect((await answer("news?all=1")) as { stories: { source: string }[] }).toMatchObject({ stories: expect.arrayContaining([expect.objectContaining({ source: "Sample news" })]) });
  });
});

it("checks a pasted order list against the demo's own prices, and leaves out tickers it doesn't have", async () => {
  const { demoList } = await import("@/desk/demo/answers");
  const price = (s: string) => ({ VT: 132.4, MSFT: 482.6, VGT: 705.2 })[s] ?? null;
  expect(demoList("What should I add this week?", price)).toBeNull();
  const list = demoList("Buy these:\nVT 5\nmsft 1\nVOO 6\nthen the rest of my cash to VGT", price)!;
  expect(list.rows.map((r) => [r.symbol, r.problem == null])).toEqual([["VT", true], ["MSFT", true], ["VOO", false]]);
  expect(list.rows[1]).toMatchObject({ shares: 0.0021, toppedUp: true });
  expect(list.rest?.symbol).toBe("VGT");
});
