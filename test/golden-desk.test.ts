import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import type { Candle } from "@/lib/market/types";
import type { CashSummary } from "@/lib/portfolio/cash";
import { addSnapshot, type Snapshot } from "@/lib/portfolio/snapshot-shared";
import type { Holding, Portfolio } from "@/lib/portfolio/types";
import type { BrokerageState } from "@/lib/schwab/brokerage";

/**
 * Net worth, the radar, buy ideas and news, recorded for the Rust server from
 * made-up holdings. Update with UPDATE_GOLDEN=1, like golden.test.ts.
 */
const FILE = "server/fixtures/desk.json";
const NOW = Date.UTC(2026, 11, 15, 10, 30);
const HOUR = 3_600_000;

const golden = JSON.parse(readFileSync("server/fixtures/golden.json", "utf8")) as { candles: Record<string, Candle[]> };

interface Scenario {
  crypto: Portfolio;
  cash: CashSummary;
  targets: object;
  snapshots: Snapshot[];
  watchlist: { market: "crypto" | "stock"; symbol: string; addedAt: number }[];
  brokerage: BrokerageState;
  /** Price history by asset, named after the series in golden.json. Anything else has none. */
  prices: Record<string, string>;
}
let now: Scenario;
let stored: Record<string, unknown> = {}; // what else is stored while the Telegram bot answers
let botNow: unknown = null;
const said: string[] = [];
vi.mock("@/lib/hyperliquid/load", () => ({ loadBot: async () => botNow, loadBotSnapshot: async () => null, botWallet: () => null }));
vi.mock("@/lib/telegram/api", () => ({ sendToOwner: async (t: string) => void said.push(t), ownerTelegramId: () => "42", whileTyping: (f: () => unknown) => f(), setCommands: async () => {}, telegramConfigured: () => true }));
vi.mock("@/lib/portfolio", () => ({ getPortfolio: async () => now.crypto }));
vi.mock("@/lib/portfolio/cash", () => ({ getCash: async () => now.cash }));
vi.mock("@/lib/portfolio/secure-store", () => ({
  readEncrypted: async (doc: string) => ({ targets: now.targets, snapshots: now.snapshots, watchlist: now.watchlist, ...stored })[doc] ?? null,
  writeEncrypted: async () => {},
}));
vi.mock("@/lib/schwab/brokerage", () => ({
  getBrokerage: async () => now.brokerage, brokerageStale: (b: BrokerageState) => b.status === "expired" || b.status === "error",
}));
vi.mock("@/lib/market/daily", () => ({
  getDailyCandles: async (market: string, symbol: string) => {
    const series = now.prices[`${market}:${symbol}`];
    if (!series) throw new Error(`No prices for ${market}:${symbol}`);
    return { candles: golden.candles[series], source: "" };
  },
}));

const { loadInsights } = await import("@/lib/analysis/load");
const { toDip } = await import("@/lib/desk/dip");
const { buildIdeas } = await import("@/lib/desk/ideas");
const { nameOf } = await import("@/lib/desk/names");
const { buildNews } = await import("@/lib/desk/news");
const { cryptoHistory } = await import("@/lib/desk/crypto-history");
const { buildOverview } = await import("@/lib/desk/overview");
const { comingUp } = await import("@/lib/desk/coming");
const { getNews } = await import("@/lib/news/load");
const { fairShare } = await import("@/lib/news/rss");
const { CHAT_SYSTEM, CHAT_TOOLS, ORDER_SYSTEM, ORDER_TOOL, toMessages } = await import("@/lib/ai/chat");
const { latestPrices } = await import("@/lib/journal/store");
const { technicals } = await import("@/lib/market/technicals");
const { handleUpdate, newsLines, ownerText } = await import("@/lib/telegram/handler");
const { userPrompt } = await import("@/lib/ai/briefs");
const { splitBriefText, templateBrief } = await import("@/lib/ai/briefs-shared");
const { sourcesOf, textOf } = await import("@/lib/ai/client");
const { shapeContext } = await import("@/lib/ai/context");
const { costUsd } = await import("@/lib/ai/pricing");
const { headlinesForAi } = await import("@/lib/news/load");
const { splitStocks } = await import("@/lib/news/weights");
const { fmtMoney, fmtPrice } = await import("@/lib/portfolio/format");
const { loadSnapshots } = await import("@/lib/portfolio/snapshots");
const { parseAccounts } = await import("@/lib/schwab/parse");
const { describeDraft } = await import("@/lib/schwab/scheduled-store");
type Waiting = Parameters<typeof describeDraft>[0] & { runAt: number };

const hold = (symbol: string, value: number, o: Partial<Holding> = {}): Holding => ({
  id: "", symbol, name: `${symbol} coin`, chain: "ethereum", walletLabel: "Main", kind: "wallet", quantity: 1.5, price: value / 1.5, value, change24hAbs: value / 50, change24hPct: 2, ...o,
});
const close = (series: string) => golden.candles[series].at(-1)!.c;
const portfolio = (holdings: Holding[], o: Partial<Portfolio> = {}): Portfolio => ({ holdings, history: [], range: "1d", sources: [{ label: "Main", ok: true }], demo: false, updatedAt: NOW, ...o });
const share = (symbol: string, longQuantity: number, averagePrice: number | undefined, marketValue: number, o: object = {}) => ({
  longQuantity, shortQuantity: 0, averagePrice, marketValue, currentDayProfitLoss: marketValue / 100, instrument: { symbol, assetType: "EQUITY", description: `${symbol} INC` }, ...o,
});
const account = (liquidationValue: unknown, positions?: object[]) => ({ securitiesAccount: { accountNumber: "made-up", positions, currentBalances: { liquidationValue } } });

const ACCOUNTS: unknown[] = [
  [account(9000.5, [share("VOO", 5, 400, 3200, { instrument: { symbol: "VOO", assetType: "COLLECTIVE_INVESTMENT" } }), share("COIN", 1, 250, 300), share("BRK/B", 2, undefined, 1000), share("TINY", 0.1, 10, 2),
    share("AAPL  270115C00200000", 1, 5, 700, { instrument: { symbol: "AAPL  270115C00200000", assetType: "OPTION" } }), share("GONE", 0, 10, 0)])],
  [account(2000, [share("VOO", 10, 100, 1500)]), account(1000, [share("VOO", 30, 200, 4500), share("KO", 3, 60, 180, { currentDayProfitLoss: undefined })])], // margin
  [account(300)],
  [], {}, [{}], [account("5000")], [account(5000, [share("VOO", 1, 1, undefined as unknown as number)])], [account(5000, [share("", 1, 1, 1)])],
];
const parsed = (body: unknown) => { try { return parseAccounts(body); } catch { return null; } };
const schwab = (i: number, status: BrokerageState["status"] = "ok"): BrokerageState => ({ data: parsed(ACCOUNTS[i]), status, updatedAt: NOW, signInExpires: NOW + 30 * HOUR });

const bank = (rows: [string, string, string, number, number | null][], error?: string): CashSummary => ({
  accounts: rows.map(([bank, name, currency, amount, valueUsd], i) => ({ id: `${i}`, bank, name, type: "Savings", currency, amount, note: "", updatedAt: NOW, valueUsd })),
  totalUsd: rows.reduce((a, r) => a + (r[4] ?? 0), 0), storage: "redis", ...(error ? { error } : {}),
});
const snap = (date: string, total: number, o: Partial<Snapshot> = {}): Snapshot => ({ date, t: Date.parse(`${date}T07:00:00Z`), crypto: total / 2, cash: total / 4, stocks: total / 4, total, partial: false, rates: { USD: 1, AUD: 0.64 }, ...o });

const SCENARIOS: Scenario[] = [
  {
    crypto: portfolio([
      hold("ETH", 900, { price: close("falling") }), hold("wstETH", 300, { kind: "staked", protocol: "Lido", change24hAbs: null }), hold("WBTC", 500), hold("usdc", 200), hold("USDC", -150, { kind: "loan", protocol: "Aave V3" }),
      hold("BOT", 400, { name: "Trading bot account", kind: "deposit", protocol: "Hyperliquid" }), hold("COIN", 50), hold("DUST", 3), hold("DUST2", 0, { change24hAbs: null }), hold("SOL", 260, { price: 1, iconUrl: "https://x.test/sol.png" }), hold("NOPRICE", 80), hold("HYPE", 40, { price: null, name: "" }),
    ]),
    cash: bank([["Bank", "Saver", "AUD", 750, 480], ["Other", "", "TWD", 9000, 280]]),
    targets: { ETH: 40, VOO: 30.004, NVDA: 20, CASH: 10 },
    snapshots: [snap("2026-12-14", 7000), snap("2026-12-14", 6900, { t: Date.parse("2026-12-14T02:00:00Z"), stocks: null }), snap("2026-12-01", 9000), snap("2026-12-10", 99_000, { partial: true }), snap("2026-12-15", 7100)],
    watchlist: [{ market: "stock", symbol: "VOO", addedAt: 1 }, { market: "stock", symbol: "NVDA", addedAt: 1 }, { market: "stock", symbol: "SOL", addedAt: 1 }, { market: "crypto", symbol: "LINK", addedAt: 1 }],
    brokerage: schwab(0),
    prices: { "crypto:ETH": "falling", "crypto:BTC": "crash", "crypto:SOL": "sideways", "crypto:COIN": "young", "crypto:HYPE": "newborn", "crypto:LINK": "hardly", "crypto:AVAX": "flat", "stock:VOO": "rising", "stock:COIN": "sideways", "stock:NVDA": "falling", "stock:SOL": "tiny", "stock:BRK.B": "rising" },
  },
  {
    crypto: portfolio([hold("ETH", 20_000, { change24hAbs: -900 }), hold("ARB", 11, { change24hAbs: 1 })], { sources: [{ label: "Main", ok: true }, { label: "Cold", ok: false }, { label: "Phone", ok: false }, { label: "Tablet", ok: true, from: NOW - 25 * 60_000 }, { label: "Old", ok: true, from: NOW - 5.5 * HOUR }, { label: "Now", ok: true, from: NOW }] }),
    cash: bank([], "No FX rate for XXX"),
    targets: { ETH: 60, VOO: 60 }, // don't add up, so ignored
    snapshots: [snap("2026-12-11", 24_000, { stocks: null, rates: {} })],
    watchlist: [],
    brokerage: schwab(1, "expired"),
    prices: { "crypto:ETH": "sideways", "crypto:ARB": "tiny", "stock:VOO": "rising" },
  },
  { crypto: portfolio([], { demo: true }), cash: bank([]), targets: [], snapshots: [], watchlist: [], brokerage: { data: null, status: "off", updatedAt: null, signInExpires: null }, prices: {} },
];

const ORDERS = [
  { symbol: "VOO", by: "usd", size: 1234.5, limitUsd: null, runAt: NOW + 5 * HOUR },
  { symbol: "KO", by: "shares", size: 0.25, limitUsd: 60.125, runAt: NOW + 4 * 24 * HOUR },
] as Waiting[];

// --- News ---
const item = (title: string, link: string, hoursAgo: number, rest = "") =>
  `<item><title>${title}</title><link>${link}</link><pubDate>${new Date(NOW - hoursAgo * HOUR).toUTCString()}</pubDate>${rest}</item>`;
const FEEDS: [string, string][] = [
  ["decrypt.co", `<rss>${item("<![CDATA[CFTC&#8217;s rule &amp; more]]>", "<![CDATA[https://a.test/x?utm_source=rss&id=1&utm_medium=b]]>", 1, "<description><![CDATA[<p><img src='x'>Hello <b>Bitcoin</b> &#x1F680;</p>]]></description>")}
    ${item("Optimism fades as Solana slips", "https://a.test/só?tsrc=1", 2)}${item("Old story", "https://a.test/old", 100)}${item("From tomorrow", "https://a.test/new", -9)}</rss>`],
  ["cointelegraph.com", `${item("Bad link", "javascript:alert(1)", 1)}${item("", "https://a.test", 1)}<item><title>No date</title><link>https://a.test</link><pubDate>soon</pubDate></item><ITEM attr="1"><TITLE>Loud tags&nbsp;work</TITLE><link>https://a.test/loud</link><pubDate>Tue, 15 Dec 2026 04:00:00 +0200</pubDate></ITEM>`],
  ["theblock.co", item(`${"Very long 🎈 ".repeat(30)}`, "https://a.test/long", 3, `<description>${"ETH and more. ".repeat(40)}</description>`) + item("&lt;script&gt;alert(1)&lt;/script&gt; hi", "http://a.test/s", 4) + item("Etherscan servers breached", "https://a.test/e", 5)],
  ["id=10000664", item("Nvidia drops", "https://b.test/n", 5) + item("Stocks rise while bitcoin sleeps", "https://b.test/r", 6)],
  ["dowjones", item("NVIDIA Drops!", "https://c.test/n", 4) + Array.from({ length: 70 }, (_, i) => item(`Market story ${i}`, `https://c.test/${i}`, 7 + i / 10)).join("")],
  ["federalreserve", item("New rules for stablecoins", "https://f.test/1", 6) + item("Circle opens a bank", "https://f.test/2", 7) + item("Tethered balloons", "https://f.test/3", 8)],
  ["s=NVDA", item("Nvidia: drops", "https://d.test/n", 3) + Array.from({ length: 55 }, (_, i) => item(`Chip story ${i}`, `https://d.test/${i}`, 20 + i / 10)).join("")],
  ["s=BRK-B", item("Berkshire buys", "https://d.test/b", 8)],
  ["s=BTC-USD", item("SOL, ETH fall", "https://d.test/f", 9)],
  ["news.google.com", [
    item("HYPE rises - again - Crypto Daily", "https://news.google.com/1", 2, '<source url="https://x.test">Crypto Daily</source>'),
    item("Loud tags work - Daily", "https://news.google.com/2", 2, '<source url="https://x.test">Daily</source>'),
    item("10 HYPE to USDC Live Exchange Rate - Bleap", "https://news.google.com/3", 2, '<source url="https://x.test">Bleap</source>'),
    item("No publisher here", "https://news.google.com/4", 2),
  ].join("")],
];
const FOLLOWED = [{ market: "crypto", symbol: "BTC", name: "Bitcoin" }, { market: "stock", symbol: "NVDA", name: "NVDA" }, { market: "crypto", symbol: "OP", name: "Optimism" }, { market: "stock", symbol: "BRK.B", name: "x" }, { market: "crypto", symbol: "SOL", name: "Solana" }, { market: "crypto", symbol: "ETH", name: "x" }, { market: "crypto", symbol: "HYPE", name: "Hyperliquid" }, { market: "crypto", symbol: "ODD", name: "a+b)" }, { market: "crypto", symbol: "USDC", name: "USDC" }, { market: "crypto", symbol: "USDT", name: "USDT" }] as const;

// --- Briefs ---
const bought = (market: "crypto" | "stock", symbol: string, date: string, qty: number, price: number, usdRate: number, thesis: string) => ({ id: date, date, market, symbol, qty, price, fees: 1.5, currency: "AUD", usdRate, thesis, createdAt: 1 });
const BUYS = [bought("stock", "VOO", "2026-12-01", 1.5, 930, 0.65, "why 🎈".repeat(80)), bought("crypto", "DOGE", "2026-11-20", 1000, 0.1234567, 1, ""), ...Array.from({ length: 16 }, (_, i) => bought("crypto", "BTC", `2026-10-${10 + i}`, 0.01, 60_000 + i, 1, `n${i}`))];
const PAID = { "stock:VOO": 641.02, "crypto:BTC": 44_655.555 };
const dayOf = (pnlUsd: number, returnPct: number | null) => ({ value: [], pnl: [], pnlUsd, volumeUsd: 0, returnPct, maxDrawdownPct: null });
const botAt = (side: "long" | "short", coin: string, leverage: number, valueUsd: number) => ({ coin, side, size: 1, entryUsd: 1, markUsd: 1, valueUsd, pnlUsd: 0, roePct: 0, leverage, liquidationUsd: null, fundingUsd: 0 });
const BOTS = [
  { label: "tradebot", accountUsd: 812.345, performance: { day: dayOf(-12.5, -1.5), week: dayOf(30.49, 4), month: dayOf(-0.4, -0.05), allTime: dayOf(0, null) }, positions: [botAt("long", "ETH", 3, 552.1), botAt("short", "BTC", 2.5, 899.5)] },
  { label: "tradebot", accountUsd: 0, performance: { day: dayOf(0, null), week: dayOf(0, null), month: dayOf(0, null), allTime: dayOf(0, null) }, positions: [] },
  null,
];
const say = async (text: string) => {
  said.length = 0;
  await handleUpdate({ message: { text, from: { id: 42 }, chat: { id: 42, type: "private" } } });
  return said.join("\n~~~\n");
};
const ALERTS = [null, { majorsDipPct: 12.5, depeg: false, levels: [{ id: "a", market: "stock", symbol: "VOO", direction: "below", price: 500 }, { id: "b", market: "crypto", symbol: "ETH", direction: "above", price: 0.5, firedAt: 3 }] }, { buyZone: false, bigDip: false, loan: false, depeg: false, housekeeping: false, botLoss: false, botLiquidation: false }];
const fullBot = (i: number, o: object = {}) => ({ label: "tradebot", addressEnd: "abcd", orders: [], fills: [], trades: [], fundingUsd: 0, truncated: false, unused: false, ...BOTS[i], stats: { count: 0, winRatePct: null, profitFactor: null, avgWinUsd: null, avgLossUsd: null, netUsd: 0, feesUsd: 0, byCoin: [] }, ...o });
const FULL_BOTS = [
  fullBot(0, { positions: [{ ...botAt("long", "ETH", 3, 552.1), pnlUsd: -8.4, liquidationUsd: 990.1, markUsd: 1380.25 }, { ...botAt("short", "BTC", 2.5, 899.5), pnlUsd: 4 }], stats: { count: 7, winRatePct: 57.142, profitFactor: 1.2345, avgWinUsd: 1, avgLossUsd: 1, netUsd: 3, feesUsd: 1, byCoin: [] } }),
  fullBot(1, { stats: { count: 1, winRatePct: 100, profitFactor: null, avgWinUsd: 1, avgLossUsd: null, netUsd: 3, feesUsd: 1, byCoin: [] } }), fullBot(1), fullBot(1, { unused: true }),
];
const from = (o: object) => ({ message: { text: " hi ", from: { id: 42 }, chat: { id: 42, type: "private" }, ...o } });
const UPDATES: unknown[] = [from({}), from({ from: { id: 43 } }), from({ chat: { id: -42, type: "group" } }), from({ chat: { id: 42, type: "group" } }), from({ from: { id: 42, is_bot: true } }), from({ text: "  " }), from({ text: 5 }), from({ from: undefined }), { edited_message: from({}).message }, {}, null, "hi"];
const turn = (role: "user" | "assistant", text: string) => ({ role, text });
const TALKS = [[turn("assistant", "a"), turn("user", " q "), turn("assistant", ""), turn("assistant", "b".repeat(9000)), turn("user", "c".repeat(2500))], Array.from({ length: 15 }, (_, i) => turn(i % 2 ? "assistant" : "user", `${i}`)), [], [turn("assistant", "only")]];

const MARK = "=== TELEGRAM ===";
const REPLIES = [
  `Let me look.\n# BTC near support\n## Markets\n- up\n${MARK}\n📈 short`, "## Markets\n- **up** `now` #1\n* _x_", `#  ${"Long 🎈".repeat(40)}  \n\nbody ${"y".repeat(1000)}`, `# T\n${MARK}\n${"🎈".repeat(2000)}`, "#\nodd", `#nothing\n${MARK}`, "",
];
const cite = (url: string, title: string | null, type = "web_search_result_location") => ({ type, url, title, cited_text: "", encrypted_index: "" });
const CONTENT = [
  { type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "# A", citations: [cite("https://a.test/x", "A"), cite("https://a.test/x", "Again"), cite("javascript:1", "Bad"), cite("http://b.test/y?z=1", null)] },
  { type: "server_tool_use", id: "1", name: "web_search", input: {} }, { type: "text", text: "\nB", citations: null }, { type: "text", text: "C", citations: [cite("https://c.test", "C", "char_location"), ...Array.from({ length: 14 }, (_, i) => cite(`https://d.test/${i}`, `${i}`))] },
];
const SPENT = [null, {}, { input_tokens: 12_345, output_tokens: 6_789, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 90_000, server_tool_use: { web_search_requests: 3 } }, { input_tokens: 5, server_tool_use: null }];

/** A day's worth of made-up stories, about a mix of things. */
const rand = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function stories(seed: number, count: number, names: string[]) {
  const r = rand(seed);
  return Array.from({ length: count }, (_, i) => ({
    title: `Story ${i}`, url: `https://s.test/${i}`, source: "S", time: NOW - i * 61_001, summary: i % 3 ? "" : "More", topic: r() > 0.5 ? "markets" as const : "crypto" as const,
    assets: r() > 0.3 ? [...new Set(Array.from({ length: 1 + Math.floor(r() * 2.5) }, () => names[Math.floor(r() ** 2 * names.length)]))] : [], ...(r() > 0.9 ? { displayOnly: true } : {}),
  }));
}
const MIXES = [
  { stories: stories(1, 160, ["NVDA", "VOO", "BTC", "KO", "QQQ", "ETH", "SOL", "SCHD"]), share: 2 / 3, held: [{ symbol: "NVDA", valueUsd: 900, etf: false }, { symbol: "VOO", valueUsd: 700, etf: true }, { symbol: "QQQ", valueUsd: 250, etf: true }], followed: ["NVDA", "VOO", "KO", "QQQ", "SCHD"] },
  { stories: stories(2, 60, ["BTC", "ETH", "AMD", "VOO"]), share: 0.15, held: [], followed: ["AMD", "VOO", "QQQ"] },
  { stories: stories(3, 40, ["VOO", "QQQ", "BTC"]), share: 2 / 3, held: [{ symbol: "VOO", valueUsd: -5, etf: true }], followed: ["VOO", "QQQ"] },
  { stories: stories(4, 12, ["BTC"]), share: 2 / 3, held: [], followed: [] },
  { stories: [], share: 0.5, held: [], followed: ["KO"] },
].map((m) => ({ ...m, followed: m.followed.map((symbol) => ({ symbol, name: symbol === "AMD" ? "Some ETF thing" : symbol })) }));

const MONEY = [0, 0.5, 0.125, 0.005, 1, 1.005, 2.675, 999.995, 1234.5, 1234567.891, 60_000, 12, 1.115, 8.345, -5.5, -0.001];
const PRICES = [...MONEY.filter((v) => v >= 0), 0.99999, 0.0031, 0.000012345, 0.123456, 0.12345, 0.9, 0.00010005];

/** Two weeks of saving four times a day, some of it failing, and then a save much later. */
function savings() {
  let list: Snapshot[] = [];
  const start = Date.parse("2026-08-31T20:00:00Z");
  const at = (t: number, partial: boolean) => snap(new Date(t + 10 * HOUR).toISOString().slice(0, 10), 1000, { t, partial });
  const all = Array.from({ length: 56 }, (_, i) => at(start + i * 6 * HOUR, i % 5 === 0 || (i > 20 && i < 26)));
  const last = start + 55 * 6 * HOUR;
  return [...all, at(last + HOUR, true), at(last + 2 * HOUR, false), at(last + 99 * 24 * HOUR, false), at(last + 90 * 24 * HOUR, false)].map((s) => {
    const next = addSnapshot(list, s);
    if (next) list = next;
    return [s, next && next.map((x) => x.t)];
  });
}

async function record() {
  const scenarios = [];
  for (const s of SCENARIOS) {
    now = s;
    const d = await loadInsights();
    const overview = (currency: string, perUsd: number) => loadSnapshots().then((snapshots) => buildOverview({
      ...s, snapshots, currency, perUsd, today: "2026-12-15", yesterday: "2026-12-14",
      order: { companies: ["KO"], etfs: ["VOO"] },
      coming: comingUp({ now: NOW, orders: ORDERS.map((o) => ({ t: o.runAt, text: `Buy ${describeDraft(o)}` })), signInExpires: s.brokerage.signInExpires }),
    }));
    const context = shapeContext(d, await loadSnapshots(), new Date(NOW + scenarios.length * 7 * HOUR), { buys: scenarios.length ? [] : BUYS, prices: PAID }, BOTS[scenarios.length] as Parameters<typeof shapeContext>[4]);
    const asked = userPrompt("asia", context, [{ headline: "h" }] as unknown as Parameters<typeof userPrompt>[2]).replace(/_json>[^]*<\/port/, "_json>…</port");
    stored = { journal: scenarios.length ? [] : BUYS, alerts: ALERTS[scenarios.length] };
    const telegram: Record<string, string> = {};
    for (const c of ["/radar", "/deploy 1000", "/deploy $2,500.50", "/deploy", "/deploy 99999999", "/networth", "/journal", "/alerts", "/price ETH", "/price stock VOO", "/price crypto LINK"]) telegram[c] = await say(c);
    const journalPrices = await latestPrices(scenarios.length ? [] : BUYS);
    stored = {};
    scenarios.push({
      ...s, telegram, journalPrices, alerts: ALERTS[scenarios.length],
      brief: { context, asked, plain: templateBrief("asia", context, "why") },
      targets: JSON.stringify(s.targets),
      want: {
        insights: {
          scores: d.radar.map((r) => ({ ...toDip(r), market: r.market, symbol: r.key, name: nameOf(r.market, r.key, r.name), priceUsd: r.price, held: r.held, watched: r.watched })),
          unscored: d.radarErrors, positions: d.positions, targets: d.targets, risk: d.risk, totalUsd: d.totalUsd, cashUsd: d.cashUsd, debtUsd: d.debtUsd, vsPeakPct: d.netWorthVsPeakPct,
        },
        failing: d.sourcesFailing,
        ideas: buildIdeas(d.radar),
        usd: await overview("USD", 1),
        aud: await overview("AUD", 1.5),
        cryptoHistory: await loadSnapshots().then((days) => (["1d", "1w", "1m"] as const).map((range) => [range, cryptoHistory({ ...s.crypto, range, history: [{ t: 1, v: 2 }] }, days, "AUD", 1.5)])),
      },
    });
  }
  vi.stubGlobal("fetch", async (url: string) => new Response(FEEDS.find(([part]) => String(url).includes(part))?.[1] ?? "<rss/>"));
  const news = await getNews([...FOLLOWED], 72, NOW);
  return {
    now: NOW,
    scenarios,
    briefs: {
      buys: BUYS, paid: PAID, bots: BOTS,
      replies: REPLIES.map((text) => [text, splitBriefText(text, "Usual")]),
      content: { blocks: CONTENT, text: textOf(CONTENT as unknown as Parameters<typeof textOf>[0]), sources: sourcesOf(CONTENT as unknown as Parameters<typeof sourcesOf>[0]) },
      spent: SPENT.map((u) => [u, costUsd(u)]),
      mixes: MIXES.map((m) => { const split = splitStocks(m.held, m.followed); return { ...m, split: { companies: [...split.companies], etfs: [...split.etfs] }, want: headlinesForAi(m.stories, m.share, split) }; }),
    },
    telegram: {
      help: await say("/help"), updates: UPDATES.map((u) => [u, ownerText(u)]), talks: TALKS.map((t) => [t, toMessages(t)]),
      bots: await FULL_BOTS.reduce(async (all, b) => { const out = await all; botNow = b; return [...out, [b, await say("/bot")]]; }, Promise.resolve([] as unknown[])),
      news: [newsLines(fairShare(news, 10), false), newsLines(news.slice(0, 3).map((n) => ({ ...n, title: "[x] y", url: "https://x.test/(a)" })), true), newsLines([], true)],
      technicals: (["1h", "1d", "1w"] as const).flatMap((i) => Object.entries(golden.candles).map(([k, c]) => [k, i, technicals(c, i)])),
    },
    records: savings(),
    orders: ORDERS.map((draft) => ({ draft })),
    accounts: ACCOUNTS.map((body) => ({ body, parsed: parsed(body) })),
    news: { feeds: FEEDS, followed: FOLLOWED, merged: news, page: buildNews(news, FOLLOWED), shared: fairShare(news, 12) },
    money: MONEY.map((v) => [v, fmtMoney(v)]),
    prices: PRICES.map((v) => [v, fmtPrice(v)]),
    fixed: [0.05, 0.25, 0.35, 1.25, 12.45, 7, 33.333].map((v) => [v, v.toFixed(1)]),
  };
}

it("the TypeScript pages still give the recorded answers", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const answers = JSON.parse(JSON.stringify(await record()));
  vi.useRealTimers();
  if (process.env.UPDATE_GOLDEN || !existsSync(FILE)) writeFileSync(FILE, `${JSON.stringify(answers)}\n`);
  expect(answers).toEqual(JSON.parse(readFileSync(FILE, "utf8")));
  // The recording is only worth something if the awkward cases are really in it.
  const [first] = answers.scenarios;
  expect(first.want.insights.positions.map((p: { key: string }) => p.key)).toContain("COIN-STOCK");
  expect(first.want.insights.unscored.map((u: { key: string }) => u.key)).toEqual(expect.arrayContaining(["SOL", "NOPRICE", "LINK"]));
  expect(answers.news.merged.some((n: { displayOnly?: boolean }) => n.displayOnly)).toBe(true);
});

it("gives Rust the same chat prompt and tools, and all of the tools only read", () => {
  const all = { system: CHAT_SYSTEM, tools: CHAT_TOOLS, orderSystem: ORDER_SYSTEM, orderTool: ORDER_TOOL };
  const prompts = "server/data/chat.json";
  if (process.env.UPDATE_GOLDEN) writeFileSync(prompts, `${JSON.stringify(all, null, 1)}\n`);
  expect(JSON.parse(readFileSync(prompts, "utf8"))).toEqual(all);
});
