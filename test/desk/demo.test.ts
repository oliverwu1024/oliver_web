import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { change, read } from "@/desk/source";
import { assetHref, href, send } from "@/desk/store";
import { BRIEF_KINDS } from "@/lib/ai/briefs-shared";
import type { DeskAsset, DeskBot, DeskBriefs, DeskCash, DeskCrypto, DeskJournal, DeskMarkets, DeskOverview, DeskRadar, DeskStocks } from "@/lib/desk/types";
import { CHART_RANGES, INTERVALS } from "@/lib/market/types";

const at = (pathname: string) => vi.stubGlobal("window", { location: { pathname } });
const request = vi.fn(async () => new Response("{}"));
beforeEach(() => {
  request.mockClear();
  vi.stubGlobal("fetch", request);
  at("/demo");
});
afterEach(() => void vi.useRealTimers());

const SYMBOLS = ["stock:WSHR", "stock:TCHF", "stock:HRBR", "stock:QRRY", "stock:TDWL", "crypto:BTC", "crypto:ETH", "crypto:SOL", "crypto:LINK", "crypto:USDC", "stock:BNDF", "stock:NRTH", "crypto:ADA"].map((s) => s.split(":"));
const order = { symbol: "WSHR", type: "MARKET", by: "usd", size: "50", limit: "", stop: "", duration: "GTC", when: "now", runAt: "", maxPrice: "", reason: "" };

describe("the public demo never asks for real data", () => {
  it("answers every page without a request", async () => {
    const keys = ["overview", "ideas", "news", "radar", "stocks", "briefs", "briefs?id=demo-1", "cash", "journal", "alerts", "bot", "markets", "news?all=1", ...["1w", "1m", "3m", "1y"].map((r) => `crypto?range=${r}`)];
    for (const [market, symbol] of SYMBOLS) {
      keys.push(`news?market=${market}&symbol=${symbol}`, `orders?symbol=${symbol}`);
      for (const range of CHART_RANGES) keys.push(`asset?market=${market}&symbol=${symbol}&range=${range}`);
      for (const bars of INTERVALS) keys.push(`asset?market=${market}&symbol=${symbol}&range=1m&bars=${bars}`);
    }
    for (const k of keys) expect(await read(k), k).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it("shows an error for anything it doesn't have, and still asks nobody", async () => {
    for (const k of ["check", "would-alert", "snapshot", "briefs?id=x", "asset?market=stock&symbol=VOO", ""]) await expect(read(k), k).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("sends no change anywhere, including an order", async () => {
    for (const path of ["act/watch", "act/ask", "act/brief", "act/targets", "act/alert", "snapshot", "/api/portfolio/refresh", "anything"]) expect(await send(path, {}), path).toMatchObject({ ok: false });
    expect(await change("orders", { do: "review", order })).toMatchObject({ step: "review", ticket: { draft: { symbol: "WSHR" } } });
    expect(await change("orders", { do: "confirm", id: "demo" })).toMatchObject({ done: true, message: expect.stringContaining("No order was sent") });
    expect(request).not.toHaveBeenCalled();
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
    const o = answer("overview") as DeskOverview;
    const r = answer("radar") as DeskRadar;
    const s = answer("stocks") as DeskStocks;
    const c = answer("crypto?range=1m") as DeskCrypto;
    const b = answer("briefs") as DeskBriefs;

    expect(o.rows.reduce((n, x) => n + x.value, 0)).toBeCloseTo(o.net, 4);
    expect(Object.values(r.targets).reduce((a, x) => a + x, 0)).toBe(100);
    expect(r.totalUsd + r.debtUsd).toBeCloseTo(o.net, 4);
    expect(c.history.at(-1)!.t).toBe(Date.parse(now));
    expect(o.history.length).toBeGreaterThan(300);
    // The line arrives at today's total without a jump.
    expect(Math.abs(o.history.at(-1)!.total / o.net - 1)).toBeLessThan(0.04);
    expect(s.buying.times.length).toBeGreaterThan(0);
    const bot = (answer("bot") as DeskBot).bot!;
    const cash = answer("cash") as DeskCash;
    const journal = answer("journal") as DeskJournal;
    const markets = answer("markets") as DeskMarkets;
    expect(o.rows.find((x) => x.kind === "bot")!.value).toBeCloseTo(bot.accountUsd, 6);
    expect(o.rows.find((x) => x.kind === "cash")!.value).toBeCloseTo(cash.totalUsd + s.account!.cashUsd, 6);
    expect(bot.stats.count).toBeGreaterThan(10);
    expect(bot.accountUsd).toBeGreaterThan(500);
    expect(journal.buys.every((x) => x.date <= journal.today)).toBe(true);
    // Nobody sells, so nothing can be logged beyond what is held.
    for (const x of journal.costs) if (x.market === "stock") expect(x.qty, x.symbol).toBeLessThanOrEqual(s.positions.find((p) => p.symbol === x.symbol)!.qty);
    expect(s.orders.every((x) => x.placedAt < Date.parse(now))).toBe(true);
    for (const g of markets.groups) for (const i of g.items) expect(answer(`asset?market=${g.market}&symbol=${i.symbol}`), i.symbol).toBeTruthy();
    expect(b.list.every((x) => BRIEF_KINDS.includes(x.kind))).toBe(true);
    expect(r.risk.volatilityPct).toBeGreaterThan(5);

    for (const [market, symbol] of SYMBOLS) for (const bars of INTERVALS) {
      const a = answer(`asset?market=${market}&symbol=${symbol}&range=1y&bars=${bars}`) as DeskAsset;
      expect(a.candles.at(-1)!.c, `${symbol} ${bars}`).toBeCloseTo(a.priceUsd, 6);
      a.candles.forEach((k, i) => {
        if (i && k.t <= a.candles[i - 1].t) throw new Error(`${symbol} ${bars}: bars out of order at ${k.t}`);
        if (!(k.l > 0 && k.l <= Math.min(k.o, k.c) && k.h >= Math.max(k.o, k.c))) throw new Error(`${symbol} ${bars}: impossible bar ${JSON.stringify(k)}`);
        if (k.t * 1000 > Date.parse(now)) throw new Error(`${symbol} ${bars}: a bar from the future`);
      });
    }
  });
});
