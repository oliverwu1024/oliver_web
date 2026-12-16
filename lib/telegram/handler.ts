import "server-only";
import { ask, MAX_QUESTION, type ChatTurn } from "@/lib/ai/chat";
import { generateBrief, loadBriefs } from "@/lib/ai/briefs";
import { BRIEF_KINDS, isBriefKind } from "@/lib/ai/briefs-shared";
import { AiUnavailable } from "@/lib/ai/client";
import { buildContext } from "@/lib/ai/load-context";
import { loadSettings } from "@/lib/alerts/store";
import { planDeploy } from "@/lib/analysis/allocation";
import { loadInsights } from "@/lib/analysis/load";
import { FLAG_TEXT, LABEL_TEXT, radar } from "@/lib/analysis/radar";
import { cleanSymbol, costBasis, parseBuy } from "@/lib/journal/journal";
import { latestPrices, loadBuys, loadWatchlist, putBuy, saveWatchlist } from "@/lib/journal/store";
import { addWatch } from "@/lib/journal/watchlist";
import { loadBot } from "@/lib/hyperliquid/load";
import { getDailyCandles } from "@/lib/market/daily";
import { technicals } from "@/lib/market/technicals";
import { ORDER_TZ } from "@/lib/market/zoned";
import { normalizeSymbol, type Market } from "@/lib/market/types";
import { fmtMoney, fmtPct, fmtPrice } from "@/lib/portfolio/format";
import { assetsOf, getNews } from "@/lib/news/load";
import { fairShare, type NewsItem } from "@/lib/news/rss";
import { sendBackup } from "@/lib/portfolio/maintenance";
import { melbourneDate } from "@/lib/portfolio/snapshots";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { isOpenOrder, ORDER_TYPE_LABEL } from "@/lib/schwab/order";
import { syncOrders } from "@/lib/schwab/orders";
import { describeDraft, loadScheduled } from "@/lib/schwab/scheduled-store";
import { ownerTelegramId, sendToOwner, setCommands, whileTyping } from "./api";
import { sendBrief } from "./briefs";

const MAX_AGE = 60 * 60_000;
const CHAT_DOC = "telegram-chat";
const CHAT_IDLE_MS = 2 * 60 * 60_000;

const COMMANDS = [
  { command: "brief", description: "Latest brief, or /brief preview for a new one" },
  { command: "radar", description: "Dip scores and buy levels" },
  { command: "price", description: "/price BTC or /price AAPL" },
  { command: "news", description: "Headlines on your assets, or /news NVDA" },
  { command: "deploy", description: "/deploy 1000 splits new money (USD)" },
  { command: "bot", description: "How the trading bot is doing" },
  { command: "orders", description: "Scheduled, waiting and recent stock orders" },
  { command: "bought", description: "/bought 0.01 BTC 45000 why I bought (USD)" },
  { command: "journal", description: "Average cost and profit per asset" },
  { command: "watch", description: "/watch NVDA follows it, /unwatch stops" },
  { command: "networth", description: "Net worth and recent change" },
  { command: "alerts", description: "What I'm watching" },
  { command: "backup", description: "A locked copy of your saved data" },
  { command: "new", description: "Start a fresh conversation" },
];

const HELP = `Ask me anything about your portfolio or the markets, or use:\n\n${COMMANDS.map((c) => `/${c.command} — ${c.description}`).join("\n")}`;

interface Update {
  message?: { text?: unknown; from?: { id?: unknown; is_bot?: unknown }; chat?: { id?: unknown; type?: unknown } };
}

/** The text of a private message from the owner; null for everyone and everything else. */
export function ownerText(update: unknown): string | null {
  const owner = ownerTelegramId();
  const m = (update as Update | null)?.message;
  if (!owner || !m || m.from?.is_bot) return null;
  if (String(m.from?.id) !== owner || String(m.chat?.id) !== owner || m.chat?.type !== "private") return null;
  return typeof m.text === "string" && m.text.trim() ? m.text.trim() : null;
}

async function radarText(): Promise<string> {
  const d = await loadInsights({ maxAgeMs: MAX_AGE });
  if (!d.radar.length) return "No radar data right now.";
  return d.radar
    .slice(0, 15)
    .map((r) => {
      const levels = r.levels.map((l) => fmtPrice(l.price)).join(", ");
      return (
        `**${r.key}** ${fmtPrice(r.price)}: ${Math.round(r.score)} · ${LABEL_TEXT[r.label]}` +
        (levels ? `\nBuy levels: ${levels}` : "") +
        (r.flags.includes("downtrend") ? `\n⚠️ ${FLAG_TEXT.downtrend}` : "")
      );
    })
    .join("\n\n");
}

async function priceText(args: string[]): Promise<string> {
  const explicit = args.find((a) => /^(stock|crypto)$/i.test(a))?.toLowerCase() as Market | undefined;
  const raw = args.find((a) => !/^(stock|crypto)$/i.test(a)) ?? "";
  const symbol = raw.includes("%") ? null : normalizeSymbol(raw);
  if (!symbol) return "Try /price BTC, /price AAPL or /price stock COIN";
  for (const market of explicit ? [explicit] : (["crypto", "stock"] as const)) {
    const c = await getDailyCandles(market, symbol).catch(() => null);
    const t = c && technicals(c.candles, "1d");
    if (!c || !t) continue;
    const dip = radar(c.candles);
    return [
      `**${symbol}** (${market}) ${fmtPrice(t.price)}${t.changePct == null ? "" : ` (${fmtPct(t.changePct, true)} today)`}`,
      dip ? `Dip score ${Math.round(dip.score)} · ${LABEL_TEXT[dip.label]}` : "",
      t.rsi14 == null ? "" : `RSI ${t.rsi14.toFixed(0)}${t.vsSma200Pct == null ? "" : ` · ${fmtPct(t.vsSma200Pct, true)} vs 200-day average`}`,
      dip?.levels.length ? `Buy levels: ${dip.levels.map((l) => fmtPrice(l.price)).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  return `I couldn't find a price for ${symbol}.`;
}

async function newsText(args: string[]): Promise<string> {
  let assets;
  if (args.length) {
    const found = await findMarket(args);
    const symbol = found && cleanSymbol(found.market, found.rest[0] ?? "");
    if (!symbol) return `I couldn't find ${args[0].toUpperCase()}.`;
    assets = [{ market: found.market, symbol }];
  } else assets = assetsOf(await loadInsights({ maxAgeMs: MAX_AGE }));
  const items = fairShare(await getNews(assets, args.length ? 24 * 7 : 72), 10);
  return newsLines(items, args.length > 0);
}

export function newsLines(items: NewsItem[], single: boolean): string {
  if (!items.length) return "No recent headlines.";
  return items
    .map((n) => `- [${n.title.replace(/[[\]]/g, "")}](${n.url.replace(/\(/g, "%28").replace(/\)/g, "%29")}) (${n.source}${single ? "" : `, ${n.assets.join(", ")}`})`)
    .join("\n\n");
}

async function deployText(arg: string | undefined): Promise<string> {
  const amount = Number((arg ?? "").replace(/[$,]/g, ""));
  if (!(amount > 0) || amount > 10_000_000) return "Try /deploy 1000 (in USD)";
  const d = await loadInsights({ maxAgeMs: MAX_AGE });
  if (!Object.keys(d.targets).length) return "Set your target allocation on the Radar page, under Invest new money, first, then I can split new money.";
  const plan = planDeploy(amount, d.positions, d.targets).filter((l) => l.amountUsd >= 0.01);
  return `**Splitting ${fmtMoney(amount)}**\n${plan
    .map((l) => `- ${l.key}: ${fmtMoney(l.amountUsd)} → ${l.afterPct.toFixed(1)}% (target ${l.targetPct}%)`)
    .join("\n")}`;
}

async function networthText(): Promise<string> {
  const c = await buildContext(new Date(), MAX_AGE);
  const n = c.netWorth;
  const p = (v: number | null) => (v == null ? "n/a" : fmtPct(v, true));
  return [
    c.demoData ? "(Demo holdings)" : "",
    `**Net worth ${fmtMoney(n.assetsUsd + n.defiDebtUsd)}**`,
    `Cash & stables ${fmtMoney(n.cashAndStablesUsd)}${n.defiDebtUsd ? ` · DeFi debt ${fmtMoney(n.defiDebtUsd)}` : ""}`,
    `1d ${p(n.change1dPct)} · 7d ${p(n.change7dPct)} · 30d ${p(n.change30dPct)}`,
    c.incompleteSources.length ? `⚠️ Not loaded: ${c.incompleteSources.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Splits "stock" / "crypto" out of the arguments; otherwise finds which market knows the ticker. */
async function findMarket(args: string[]): Promise<{ market: Market; rest: string[] } | null> {
  const explicit = args.find((a) => /^(stock|crypto)$/i.test(a))?.toLowerCase() as Market | undefined;
  const rest = args.filter((a) => !/^(stock|crypto)$/i.test(a));
  if (explicit) return { market: explicit, rest };
  const symbol = rest[0] ?? "";
  for (const market of ["crypto", "stock"] as const) {
    const s = cleanSymbol(market, symbol);
    if (s && (await getDailyCandles(market, s).catch(() => null))) return { market, rest };
  }
  return null;
}

async function boughtText(args: string[]): Promise<string> {
  const usage = "Try /bought 0.01 BTC 45000 why I bought. The price is per unit in USD; for another currency or date, use the Journal page.";
  const explicit = /^(stock|crypto)$/i.test(args[0] ?? "") ? [args[0]] : [];
  const [qty, symbol, price, ...why] = args.slice(explicit.length);
  if (!qty || !symbol || !price) return usage;
  const found = await findMarket([...explicit, symbol]);
  if (!found) return `I couldn't find ${symbol.toUpperCase()}. Nothing was logged.`;
  const today = melbourneDate();
  const buy = parseBuy({ market: found.market, symbol, qty, price, fees: "", currency: "USD", date: today, thesis: why.join(" ") }, today);
  if (typeof buy === "string") return `${buy} Nothing was logged.\n\n${usage}`;
  const error = await putBuy(buy);
  if (error) return error;
  return `✅ Logged: ${buy.qty} ${buy.symbol} (${buy.market}) at ${fmtPrice(buy.price)}, ${fmtMoney(buy.qty * buy.price)} in total.`;
}

async function journalText(): Promise<string> {
  const buys = await loadBuys();
  if (!buys.length) return "Your journal is empty. Log a buy with /bought 0.01 BTC 45000 why I bought";
  return costBasis(buys, await latestPrices(buys))
    .map(
      (r) =>
        `**${r.symbol}** avg ${fmtPrice(r.avgUsd)}` +
        (r.pnlPct == null ? " (no current price)" : `, now ${fmtPrice(r.priceUsd)}: ${fmtPct(r.pnlPct, true)} (${fmtMoney(r.pnlUsd!)})`),
    )
    .join("\n");
}

async function watchText(args: string[]): Promise<string> {
  const list = await loadWatchlist();
  if (!args.length) return list.length ? `Watching: ${list.map((w) => w.symbol).join(", ")}` : "Your watchlist is empty. Try /watch NVDA";
  const found = await findMarket(args);
  if (!found) return `I couldn't find ${args[0].toUpperCase()}.`;
  const next = addWatch(list, found.market, found.rest[0] ?? "");
  if (typeof next === "string") return next;
  await saveWatchlist(next);
  return `👀 Watching ${next[next.length - 1].symbol} (${found.market}). It's now in your radar, alerts and briefs.`;
}

async function unwatchText(arg = ""): Promise<string> {
  const list = await loadWatchlist();
  const next = list.filter((w) => w.symbol !== cleanSymbol(w.market, arg));
  if (next.length === list.length) return `${arg.toUpperCase() || "That"} isn't on your watchlist.`;
  await saveWatchlist(next);
  return `Stopped watching ${arg.toUpperCase()}.`;
}

async function botText(): Promise<string> {
  const d = await loadBot();
  if (!d) return "No bot wallet is set up.";
  if (d.unused) return "The bot hasn't been funded or traded on Hyperliquid yet.";
  const money = (v: number) => `${v > 0 ? "+" : ""}${fmtMoney(v)}`;
  const line = (name: string, p: { pnlUsd: number; returnPct: number | null }) => `${name} ${money(p.pnlUsd)}${p.returnPct == null ? "" : ` (${fmtPct(p.returnPct, true)})`}`;
  const s = d.stats;
  return [
    `**Trading bot ${fmtMoney(d.accountUsd)}**`,
    [line("24h", d.performance.day), line("7d", d.performance.week), line("30d", d.performance.month)].join("\n"),
    s.count ? `${s.count} trades, ${s.winRatePct!.toFixed(0)}% won${s.profitFactor == null ? "" : `, won ÷ lost ${s.profitFactor.toFixed(2)}×`}` : "No completed trades yet.",
    d.positions.length
      ? `**Open**\n${d.positions.map((p) => `- ${p.side} ${p.coin} ${p.leverage}×: ${money(p.pnlUsd)}${p.liquidationUsd == null ? "" : `, liquidation at ${fmtPrice(p.liquidationUsd)} (now ${fmtPrice(p.markUsd)})`}`).join("\n")}`
      : "No open positions.",
  ].join("\n\n");
}

const shortTime = (t: number, timeZone = "Australia/Melbourne") =>
  new Date(t).toLocaleString("en-AU", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Read-only view of the order lists. Placing and cancelling only happen on the site. */
async function ordersText(): Promise<string> {
  const [scheduled, orders] = await Promise.all([loadScheduled(), syncOrders()]);
  const waiting = orders.filter(isOpenOrder);
  const done = orders.filter((o) => !isOpenOrder(o)).slice(0, 5);
  const price = (o: (typeof orders)[number]) => fmtPrice(o.fillPriceUsd ?? o.estPriceUsd);
  const parts = [
    scheduled.length &&
      `**Scheduled**\n${scheduled.map(({ draft: d }) => `- ${describeDraft(d)}, ${ORDER_TYPE_LABEL[d.type].toLowerCase()} order, ${shortTime(d.runAt, ORDER_TZ)} New York time`).join("\n")}`,
    waiting.length &&
      `**Waiting at Schwab**\n${waiting.map((o) => `- ${o.shares} ${o.symbol} at ${price(o)}${o.status === "unknown" ? " ⚠️ unconfirmed, check Schwab" : ""}`).join("\n")}`,
    done.length &&
      `**Recent**\n${done.map((o) => (o.filledShares > 0 ? `- ✅ ${o.filledShares} ${o.symbol} at ${price(o)}` : `- ❌ ${o.symbol}: ${o.status.replace("-", " ")}`) + `, ${shortTime(o.placedAt)}`).join("\n")}`,
  ].filter(Boolean);
  return parts.length ? parts.join("\n\n") : "No orders yet. You can place or schedule one on the Buy page.";
}

async function alertsText(): Promise<string> {
  const s = await loadSettings();
  const on = [
    s.buyZone && "an asset entering the strong buy zone",
    s.bigDip && `BTC, ETH or a stock down ${s.majorsDipPct}% in 7 days (other coins ${s.othersDipPct}%)`,
    s.loan && `a DeFi loan above ${s.loanLtvPct}% of its collateral`,
    s.depeg && `a stablecoin below $${s.depegBelow}`,
    s.botLoss && `the trading bot down ${s.botLossPct}% in 24 hours (checked every 5 minutes)`,
    s.botLiquidation && `the bot within ${s.botLiquidationPct}% of a liquidation (checked every 5 minutes)`,
    s.housekeeping && "data sources failing, or AI spend near the cap",
    ...s.levels.filter((l) => !l.firedAt).map((l) => `${l.symbol} ${l.direction} ${fmtPrice(l.price)}`),
  ].filter(Boolean);
  return on.length ? `I check every hour for:\n${on.map((x) => `- ${x}`).join("\n")}` : "All alerts are off.";
}

/** Said after the file, or instead of it. */
const BACKUP_TEXT: Record<Awaited<ReturnType<typeof sendBackup>>, string> = {
  sent: "Backup sent. Keep the file and your DATA_ENCRYPTION_KEY in different places, because you need both to open it.",
  "nothing-to-save": "There is nothing saved to back up yet.",
  "rotate-first": "I can't make a backup yet. Some saved data is still locked with the old key.",
  "no-new-key": "I can't make a backup yet. DATA_ENCRYPTION_KEY isn't set.",
};

async function chat(text: string): Promise<string> {
  const saved = await readEncrypted<{ t: number; turns: ChatTurn[] }>(CHAT_DOC).catch(() => null);
  const history = saved && Date.now() - saved.t < CHAT_IDLE_MS ? saved.turns : [];
  const turns: ChatTurn[] = [...history, { role: "user", text: text.slice(0, MAX_QUESTION) }];
  const a = await ask(turns, { maxAgeMs: MAX_AGE });
  await writeEncrypted(CHAT_DOC, { t: Date.now(), turns: [...turns, { role: "assistant", text: a.text }].slice(-10) });
  return a.text;
}

async function respond(text: string): Promise<void> {
  const [head, ...args] = text.split(/\s+/);
  if (!head.startsWith("/")) return sendToOwner(await chat(text));

  switch (head.slice(1).split("@")[0].toLowerCase()) {
    case "start":
      await setCommands(COMMANDS).catch((e) => console.warn("[telegram]", e));
      return sendToOwner(`Hi! ${HELP}`);
    case "help":
      return sendToOwner(HELP);
    case "brief": {
      const kind = args[0]?.toLowerCase();
      if (isBriefKind(kind)) return sendBrief(await generateBrief(kind));
      if (kind) return sendToOwner(`Pick one of: ${BRIEF_KINDS.join(", ")}`);
      const [latest] = await loadBriefs();
      return latest ? sendBrief(latest) : sendToOwner(`No briefs yet. Try /brief ${BRIEF_KINDS[0]}`);
    }
    case "radar":
      return sendToOwner(await radarText(), { link: { text: "Open radar", path: "/desk?page=radar" } });
    case "price":
      return sendToOwner(await priceText(args));
    case "news":
      return sendToOwner(await newsText(args), { link: { text: "All news", path: "/desk?page=news" } });
    case "deploy":
      return sendToOwner(await deployText(args[0]));
    case "bot":
      return sendToOwner(await botText(), { link: { text: "Open bot page", path: "/desk?page=bot" } });
    case "orders":
      return sendToOwner(await ordersText(), { link: { text: "Open orders", path: "/desk?page=orders" } });
    case "bought":
      return sendToOwner(await boughtText(args));
    case "journal":
      return sendToOwner(await journalText(), { link: { text: "Open journal", path: "/desk?page=journal" } });
    case "watch":
      return sendToOwner(await watchText(args));
    case "unwatch":
      return sendToOwner(await unwatchText(args[0]));
    case "networth":
      return sendToOwner(await networthText());
    case "alerts":
      return sendToOwner(await alertsText(), { link: { text: "Change alerts", path: "/desk?page=alerts" } });
    case "backup":
      return sendToOwner(BACKUP_TEXT[await sendBackup()]);
    case "new":
      await writeEncrypted(CHAT_DOC, { t: 0, turns: [] });
      return sendToOwner("Fresh start. What would you like to know?");
    default:
      return sendToOwner(`I don't know that command.\n\n${HELP}`);
  }
}

/** Handle one Telegram update. Anyone but the owner is ignored without a reply. */
export async function handleUpdate(update: unknown): Promise<"ok" | "ignored"> {
  const text = ownerText(update);
  if (!text) return "ignored";
  try {
    await whileTyping(() => respond(text));
  } catch (e) {
    console.error("[telegram]", e instanceof Error ? e.message : e);
    await sendToOwner(e instanceof AiUnavailable ? `I can't answer that right now: ${e.message}.` : "Something went wrong. Try again in a minute.");
  }
  return "ok";
}
