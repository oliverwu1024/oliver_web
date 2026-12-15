import { revalidateTag } from "next/cache";
import { cookies } from "next/headers";
import { align, differences, ROOM } from "@/lib/desk/compare";
import { respond } from "@/lib/desk/respond";
import { shareSettings } from "@/lib/desk/server-settings";
import type { DeskNewsPage } from "@/lib/desk/types";
import { DISPLAY_COOKIE } from "@/lib/portfolio/fx";
import { MARKET_DATA_TAG } from "@/lib/portfolio/redis";
import { GET as alerts } from "../alerts/route";
import { GET as asset } from "../asset/route";
import { GET as bot } from "../bot/route";
import { GET as briefs } from "../briefs/route";
import { GET as cash } from "../cash/route";
import { GET as crypto } from "../crypto/route";
import { GET as ideas } from "../ideas/route";
import { GET as journal } from "../journal/route";
import { GET as markets } from "../markets/route";
import { GET as news } from "../news/route";
import { GET as overview } from "../overview/route";
import { GET as radar } from "../radar/route";

export const maxDuration = 60;

type Ask = (req: Request) => Promise<Response>;
const QUESTIONS: [string, Ask][] = [
  ["overview", overview], ["crypto?range=1m", crypto], ["radar", radar], ["ideas", ideas], ["cash", cash], ["journal", journal], ["markets", markets],
  ["bot", bot], ["briefs", briefs], ["alerts", alerts], ["news?all=1", news], ["asset?market=crypto&symbol=BTC", asset], ["asset?market=stock&symbol=VOO", asset],
];
/** What the Rust server isn't told yet, and the time of asking. */
const SKIP = /^(ai|telegram|spend\.budget|updatedAt|holdings\.\d+\.id|candles\.\d+\.v)$/;
/** Whole points, and the small result of two large numbers: a tiny price move changes these by more. */
const JUMPY = /(score|pnlUsd|pnlPct|change|fundingUsd)$/i;
/** The day's move is what is left between two large numbers, so a live price shifts it most. */
const MOVE = /(^|\.)(move|change24hAbs)$/;
const AT_ONCE = 3;
/** Vercel stops the whole page after 60 seconds, so no question may hold up the rest. */
const EACH_MS = 20_000;
const ALL_MS = 50_000;

function server(): { url: string; secret: string } {
  const url = process.env.DESK_SERVER_URL?.trim().replace(/\/+$/, "");
  const secret = process.env.DESK_SERVER_SECRET?.trim();
  if (!url || !secret) throw new Error("Set DESK_SERVER_URL and DESK_SERVER_SECRET first, then redeploy");
  const local = process.env.NODE_ENV === "development" && url.startsWith("http://localhost:");
  if (!local && !/^https:\/\/[a-z0-9.-]+$/i.test(url)) throw new Error("DESK_SERVER_URL must be https:// and the host name, nothing else");
  return { url, secret };
}

/** Says that a wallet failed without naming it. */
function unloaded(body: unknown, side: string): string | null {
  const notices = (body as { notices?: unknown } | null)?.notices;
  const failed = Array.isArray(notices) && notices.some((n) => typeof n === "string" && n.includes("didn't load"));
  return failed ? `a wallet or account didn't load ${side}` : null;
}

const hasStories = (v: unknown): v is DeskNewsPage => Array.isArray((v as Partial<DeskNewsPage> | null)?.stories);

/** A feed that fails on one side shifts every story after it, so compare the stories both have. */
function sameStories(a: DeskNewsPage, b: DeskNewsPage): [unknown, unknown, string | null] {
  const both = (x: DeskNewsPage, y: DeskNewsPage) => {
    const there = new Set(y.stories.map((s) => s.url));
    return Object.fromEntries(x.stories.filter((s) => there.has(s.url)).map((s) => [s.url, s]));
  };
  const [x, y] = [both(a, b), both(b, a)];
  const shared = Object.keys(x).length;
  const all = Math.max(a.stories.length, b.stories.length);
  return [Object.values(x), Object.keys(x).map((url) => y[url]), shared < all ? `${shared} of ${all} stories are in both` : null];
}

/** The same sentence with a slightly different price in it. */
const sameWords = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.replace(/[\d.,]+/g, "#") === b.replace(/[\d.,]+/g, "#");

const kind = (v: unknown) => (v === undefined ? "missing" : v === null ? "empty" : Array.isArray(v) ? "a list" : typeof v === "string" ? "text" : typeof v);

async function check(question: string, ask: Ask, rust: { url: string; secret: string }, currency: string, deadline: number) {
  const left = () => Math.min(EACH_MS, deadline - Date.now());
  if (left() < 2_000) return { question, siteMs: null, rustMs: null, result: "No time left, open the page again in a few minutes" };
  const timed = async (get: () => Promise<Response>) => {
    const start = performance.now();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("late")), Math.max(left(), 1)); });
    const res = await Promise.race([get(), late]).finally(() => clearTimeout(timer));
    const body: unknown = await res.json().catch(() => null);
    return { status: res.status, body, ms: Math.round(performance.now() - start) };
  };
  // The site goes first: it may have to renew the Schwab sign-in that Rust then reads with.
  const site = await timed(() => ask(new Request(`https://site.invalid/api/desk/${question}`))).catch(() => null);
  if (!site) return { question, siteMs: null, rustMs: null, result: "The site itself took too long, so there was nothing to compare" };
  const theirs = await timed(() =>
    fetch(`${rust.url}/api/desk/${question}`, {
      headers: { authorization: `Bearer ${rust.secret}`, cookie: `${DISPLAY_COOKIE}=${currency}` },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(EACH_MS),
    }),
  ).catch(() => null);
  const line = { question, siteMs: site.ms, rustMs: theirs?.ms ?? null };
  if (!theirs) return { ...line, result: "Rust didn't answer" };
  if (site.status !== theirs.status) return { ...line, result: `The site answered ${site.status}, Rust ${theirs.status}` };
  if (site.status !== 200) return { ...line, result: `Both answered ${site.status}` };
  const [a, b, note] = question.startsWith("news") && hasStories(site.body) && hasStories(theirs.body) ? sameStories(site.body, theirs.body) : [site.body, theirs.body, null];
  const found = differences(...align(a, b)).filter((d) => d.gap > (MOVE.test(d.path) ? 0.2 : JUMPY.test(d.path) ? 0.03 : ROOM) && !SKIP.test(d.path) && !sameWords(d.a, d.b));
  const extra = [note, unloaded(site.body, "here"), unloaded(theirs.body, "in Rust")].filter((x) => x !== null);
  const notes = extra.length ? { notes: extra } : {};
  if (!found.length) return { ...line, result: "same", ...notes };
  // Only where they differ and by how much. Never the amounts, so the owner can share this.
  const where = found.slice(0, 25).map((d) => {
    // Some answers are keyed by asset name. Keep the field, hide the asset.
    const path = d.path.replace(/^(prices|targets)\..*/, "$1");
    return `${path}: ${Number.isFinite(d.gap) ? `${(d.gap * 100).toFixed(1)}% apart` : `${kind(d.a)} here, ${kind(d.b)} in Rust`}`;
  });
  return { ...line, result: `${found.length} different`, ...notes, where };
}

/** Asks this site and the Rust server the same questions about the real holdings. */
export const GET = (req: Request) =>
  respond(async () => {
    const rust = server();
    const currency = (await cookies()).get(DISPLAY_COOKIE)?.value.replace(/[^A-Za-z]/g, "") ?? "";
    if (!new URL(req.url).searchParams.has("compare")) {
      // Both start from new prices, so a difference isn't just one side remembering older ones. Comparing
      // is a second request: in this one the site would ask for everything again each time, and hit limits.
      await shareSettings(); // Rust reads them again on refresh
      revalidateTag(MARKET_DATA_TAG, { expire: 0 });
      await fetch(`${rust.url}/api/desk/refresh`, { method: "POST", headers: { authorization: `Bearer ${rust.secret}` }, redirect: "error", signal: AbortSignal.timeout(10_000) }).catch(() => null);
      return new Response(null, { status: 307, headers: { location: "/api/desk/check?compare=1", "cache-control": "no-store" } });
    }
    const deadline = Date.now() + ALL_MS;
    const answers: Awaited<ReturnType<typeof check>>[] = [];
    const left = QUESTIONS.map((q, i) => ({ q, i }));
    const worker = async () => {
      for (let x = left.shift(); x; x = left.shift()) answers[x.i] = await check(...x.q, rust, currency, deadline);
    };
    // The first one alone: it reads every wallet, and asking for them all three times at once runs into Zerion's limit.
    const first = left.shift()!;
    answers[first.i] = await check(...first.q, rust, currency, deadline);
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    return { summary: `${answers.filter((a) => a.result === "same").length} of ${answers.length} match`, answers };
  });
