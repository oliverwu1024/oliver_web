import type { RadarRow } from "@/lib/analysis/load";
import type { Brief } from "@/lib/ai/briefs-shared";
import { planDeploy } from "@/lib/analysis/allocation";
import type { DeskNews, DeskOverview, DeskRadar } from "@/lib/desk/types";
import type { NewsItem } from "@/lib/news/rss";
import { fmtMoney, fmtPct, fmtPrice } from "@/lib/portfolio/format";

/**
 * The demo's headlines, briefs and answers. All written by hand, about events
 * that didn't happen, with figures filled in from the sample portfolio.
 */

const HOUR = 36e5;

/** Assets (none for the market as a whole), topic, hours ago, headline, summary. Nothing here should read as real news about a real coin. */
const HEADLINES: [string[], NewsItem["topic"], number, string, string?][] = [
  [["HRBR"], "markets", 2, "Harbour Cloud slips after trimming its outlook for next quarter", "The made-up company expects slower growth while two large customers renew their contracts. It left its full-year plans alone."],
  [["QRRY"], "markets", 5, "Quarry Semiconductor says its new plant is ahead of schedule", "Production could start a quarter early in this invented story, which would ease a shortage that doesn't exist."],
  [["BTC"], "crypto", 7, "Sample story: a quiet day for Bitcoin", "A placeholder for the kind of story this page shows about a coin you own, with a short summary under the headline."],
  [[], "markets", 9, "Imaginary markets close a little higher"],
  [["TDWL"], "markets", 11, "Tidewell Health opens its twentieth clinic", "The clinic is as fictional as the company."],
  [["ETH"], "crypto", 14, "Sample story: what staking Ether means for long-term holders", "Staked coins earn rewards for helping to run the network, and can take time to withdraw."],
  [[], "crypto", 16, "Sample story: how to read a price chart without losing a weekend"],
  [["WSHR", "TCHF"], "markets", 20, "Made-up fund managers expect a calmer month"],
  [["NRTH"], "markets", 23, "Northgate Rail orders forty new locomotives"],
  [["QRRY", "TCHF"], "markets", 27, "Chip makers lead an imaginary rally in technology shares"],
  [["SOL"], "crypto", 31, "Sample story: how Solana staking rewards are paid"],
  [[], "markets", 34, "A central bank that doesn't exist leaves rates unchanged"],
  [["HRBR"], "markets", 38, "Three analysts who don't exist disagree about Harbour Cloud"],
  [[], "crypto", 41, "Sample story: why wallets have recovery phrases"],
  [["LINK"], "crypto", 44, "Sample story: what an oracle network does"],
  [["USDC"], "crypto", 48, "Sample story: how a stablecoin keeps to a dollar"],
  [["TDWL"], "markets", 52, "Tidewell Health keeps its dividend unchanged"],
  [["WSHR"], "markets", 57, "Sample story: why broad funds suit patient people"],
  [["BTC"], "crypto", 60, "Sample story: the four-year cycle, explained"],
];

/** Newest first. The links go to a page set aside for examples. */
export const STORIES = (now: number): NewsItem[] =>
  HEADLINES.map(([assets, topic, hours, title, summary = ""], i) => ({ title, assets, topic, summary, time: now - hours * HOUR, source: "Sample news", url: `https://example.com/?story=${i + 1}` }));

export const newsFor = (symbol: string | null, now: number): DeskNews[] =>
  STORIES(now).filter((n) => (symbol ? n.assets.includes(symbol.toUpperCase()) : n.assets.length > 0)).slice(0, 6)
    .map(({ title, assets, time, source, url }) => ({ title, assets, time, source, url }));

const pct = (v: number | null | undefined) => (v == null ? "unchanged" : fmtPct(v, true));
const level = (r: RadarRow) => (r.levels[0] ? `first buying level ${fmtPrice(r.levels[0].price)}, ${Math.abs(r.levels[0].distancePct).toFixed(1)}% below` : "no clear buying level below the price");

/** Newest first. */
export function briefsFor(rows: RadarRow[], o: DeskOverview, now: number): Brief[] {
  const [first, second] = rows;
  const row = (id: string) => o.rows.find((r) => r.id === id);
  const line = (r: RadarRow) => `- **${r.name} (${r.key})**: dip score ${r.score}, ${level(r)}.`;
  const brief = (id: string, kind: Brief["kind"], hoursAgo: number, title: string, body: string): Brief => ({
    id, kind, title, body, createdAt: new Date(now - hoursAgo * HOUR).toISOString(), telegram: "", sources: [], costUsd: 0, mode: "ai",
  });
  return [
    brief("demo-4", "us-pre", 3, `${first.name} is the deepest dip before the open`, `
Your portfolio is at **${fmtMoney(o.net)}**, ${pct(o.movePct)} over the last day.${o.movers.length ? ` ${o.movers.join(" and ")} did most of that.` : ""}

### Worth a look today
${rows.slice(0, 3).map(line).join("\n")}

${first.name} scores highest because it is ${Math.abs(first.drawdown1yPct ?? 0).toFixed(0)}% below its one-year high, with a daily RSI of ${first.rsiDaily?.toFixed(0)}. That makes it cheaper than it was, not certain to rise.

### Your stocks
- **Harbour Cloud** trimmed its outlook in this made-up story, and moved ${pct(row("stock:HRBR")?.movePct)} in the last day.
- **Quarry Semiconductor** moved ${pct(row("stock:QRRY")?.movePct)}. It has run a long way this year, so its dip score is one of the lowest here.

### Crypto
- **BTC** moved ${pct(row("crypto:BTC")?.movePct)} and **ETH** ${pct(row("crypto:ETH")?.movePct)}.

### A simple plan
If you add today, split it. Put half in now and leave a limit order at the first level for the rest.`),
    brief("demo-3", "asia", 13, "Quiet session, with no new buying levels reached", `
Nothing in this sample portfolio reached a buying level overnight.

### What to watch
${[first, second].map(line).join("\n")}

### Cash
You have **${fmtMoney(o.rows.find((r) => r.kind === "cash")?.value ?? 0)}** in cash, plus your stablecoins. There's no hurry to use it.`),
    brief("demo-2", "us-close", 19, "Your two funds decide how a day feels", `
Your two ETFs are your largest holdings, so most days go the way they go.

### The close
- **World Shares ETF** moved ${pct(row("stock:WSHR")?.movePct)}.
- **Technology Fund ETF** moved ${pct(row("stock:TCHF")?.movePct)}.

### What it means for you
Your stocks overlap with your technology fund. When one falls, expect the others to follow.`),
    brief("demo-1", "weekly", 88, "A steady week, with more technology than you planned", `
A sample of the longer weekend review.

### Against your targets
Technology has grown faster than the rest, so new money should go to whatever is furthest below its target. The plan on the Radar page works that out for you.

### Candidates for next week
1. **${first.name}**: ${level(first)}.
2. **${second.name}**: ${level(second)}.

### One risk to keep in mind
Your coins tend to fall together. Owning three of them spreads the risk less than it seems.`),
  ].map((b) => ({ ...b, body: b.body.trim() }));
}

const NOTE = "*A sample answer, written in advance. The real one asks Claude.*";

/** Answers to the three example questions. Anything else gets none. */
export function answerTo(question: string, d: DeskRadar, o: DeskOverview): string | null {
  const q = question.toLowerCase();
  if (q.startsWith("what should i add")) {
    const plan = planDeploy(1000, d.positions, d.targets, { useTilt: true }).slice(0, 3);
    return `If you have $1,000 to invest, your targets and today's dip scores point to:\n\n${plan.map((l) => `- **${l.key === "CASH" ? "Cash" : l.key}**: ${fmtMoney(l.amountUsd)}, which brings it to ${l.afterPct.toFixed(1)}% against a target of ${l.targetPct.toFixed(1)}%`).join("\n")}\n\nThese are the holdings furthest below your targets, leaning toward the ones that have dipped.\n\n${NOTE}`;
  }
  if (q.startsWith("what is my biggest risk")) {
    const top = [...d.risk.perAsset].sort((a, b) => b.weightPct - a.weightPct)[0];
    return `**Concentration.** Your three largest holdings are ${d.risk.top3Pct.toFixed(0)}% of the portfolio, and ${top.key} alone is ${top.weightPct.toFixed(0)}%.\n\nHeld for the last year, today's mix would have swung about ${d.risk.volatilityPct?.toFixed(0)}% a year, with a worst drop of ${Math.abs(d.risk.maxDrawdownPct ?? 0).toFixed(0)}%.\n\n${NOTE}`;
  }
  if (q.startsWith("what moved crypto")) {
    const coins = o.rows.filter((r) => r.market === "crypto" && r.kind === "asset");
    return `Nothing real: these prices are invented. Over the last day in the sample data:\n\n${coins.map((c) => `- **${c.symbol}** ${fmtPct(c.movePct ?? 0, true)}`).join("\n")}\n\nThe real version searches the news and explains the moves, with links to its sources.\n\n${NOTE}`;
  }
  return null;
}
