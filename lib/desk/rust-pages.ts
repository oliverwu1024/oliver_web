import "server-only";
import { cookies } from "next/headers";
import { DISPLAY_COOKIE } from "@/lib/portfolio/fx";
import { accessToken, schwabConfigured, SchwabSignInNeeded } from "@/lib/schwab/oauth";
import { inRust, rustServer } from "./rust-server";

/**
 * Lets the Rust server answer for the desk's pages, when "pages" is in
 * RUST_JOBS. It only reads. Whenever Rust has no good answer the site loads the
 * page itself, so a broken server makes the desk slower, not empty.
 */
const PAGES = ["overview", "crypto", "radar", "ideas", "news", "asset", "markets", "bot", "cash", "journal", "briefs", "alerts"];

/** These two only once Rust has Schwab's keys. "orders" here is the lookup on the buy page. Buying never goes through this file. */
const SCHWAB_PAGES = ["stocks", "orders"];

/** An address the check page uses to say "answer here", so it never compares Rust with itself. */
export const HERE = "https://site.invalid";

/** Leaves time for the site to do it after all: these requests may take 60 seconds. */
const TIMEOUT_MS = 25_000;
/** After a failure, don't make every page wait for a server that is down. */
const REST_MS = 60_000;
let restUntil = 0;

const call = (path: string, init: RequestInit = {}) => {
  const { url, secret } = rustServer();
  return fetch(`${url}${path}`, {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), ...init, headers: { ...init.headers, authorization: `Bearer ${secret}` },
  });
};

/** Until "stocks" moves, only this site can renew the sign-in that Rust reads Schwab with. */
const renewSchwab = async () => {
  if (!inRust("stocks") && schwabConfigured()) await accessToken().catch((e) => e instanceof SchwabSignInNeeded || console.warn("[schwab]", e));
};

/** The answer to an owner's request, or null when the site should find it. Check the owner first. */
export async function pageFromRust(req: Request): Promise<{ status: number; body: ArrayBuffer } | null> {
  const { origin, pathname, search } = new URL(req.url);
  const asked = (p: string) => pathname === `/api/desk/${p}`;
  const page = PAGES.find(asked) ?? SCHWAB_PAGES.find(asked);
  if (!page || origin === HERE || req.method !== "GET" || !inRust(PAGES.includes(page) ? "pages" : "stocks") || Date.now() < restUntil) return null;
  try {
    await renewSchwab();
    const currency = (await cookies()).get(DISPLAY_COOKIE)?.value.replace(/[^A-Za-z]/g, "") ?? "";
    const res = await call(`/api/desk/${page}${search}`, { headers: { cookie: `${DISPLAY_COOKIE}=${currency}` } });
    const body = await res.arrayBuffer();
    if (res.status === 200 || res.status === 400) return { status: res.status, body };
    // One page that failed, like a price that couldn't be found. The server itself is fine.
    console.error(`[rust] ${page} responded ${res.status}, so the site loads it`);
  } catch (e) {
    restUntil = Date.now() + REST_MS;
    console.error(`[rust] ${page}: ${e instanceof Error ? e.message : e}. The site loads pages for a minute`);
  }
  return null;
}

/** "Refresh now" has to reach whoever remembers the prices. */
export async function refreshRust(): Promise<void> {
  if (!inRust("pages")) return;
  try {
    await call("/api/desk/refresh", { method: "POST", signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    console.error("[rust] refresh:", e instanceof Error ? e.message : e);
  }
}
