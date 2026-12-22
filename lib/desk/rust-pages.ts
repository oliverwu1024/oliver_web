import "server-only";
import { cookies } from "next/headers";
import { DISPLAY_COOKIE } from "@/lib/portfolio/fx";
import { rustServer } from "./rust-server";

/**
 * The Rust server answers for the desk's pages. It only reads. This side checks
 * the owner first (respond.ts) and passes the request on with the display currency.
 */
const PAGES = ["overview", "crypto", "radar", "ideas", "news", "asset", "markets", "bot", "cash", "journal", "briefs", "alerts", "chats", "stocks", "orders", "stocks-history"];

/** These requests may take a while: Rust loads every wallet when its copy is old. */
const TIMEOUT_MS = 55_000;

const call = (path: string, init: RequestInit = {}) => {
  const { url, secret } = rustServer();
  return fetch(`${url}${path}`, {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), ...init, headers: { ...init.headers, authorization: `Bearer ${secret}` },
  });
};

/** What the page shows when Rust can't answer: its own words if it had any. */
function problem(said: string, status = 502) {
  let error: unknown;
  try {
    error = (JSON.parse(said) as { error?: unknown }).error;
  } catch { /* not its own words */ }
  const text = JSON.stringify({ error: typeof error === "string" ? error : "The server isn't answering" });
  return { status, body: new TextEncoder().encode(text).buffer as ArrayBuffer };
}

/** Rust's answer to an owner's request for one of the pages. Check the owner first. */
export async function pageFromRust(req: Request): Promise<{ status: number; body: ArrayBuffer }> {
  const { pathname, search } = new URL(req.url);
  const page = PAGES.find((p) => pathname === `/api/desk/${p}`);
  if (!page || req.method !== "GET") return problem("", 404);
  try {
    const currency = (await cookies()).get(DISPLAY_COOKIE)?.value.replace(/[^A-Za-z]/g, "") ?? "";
    const res = await call(`/api/desk/${page}${search}`, { headers: { cookie: `${DISPLAY_COOKIE}=${currency}` } });
    const body = await res.arrayBuffer();
    if (res.status === 200 || res.status === 400) return { status: res.status, body };
    // One page that failed, like a price that couldn't be found. The server itself is fine.
    console.error(`[rust] ${page} responded ${res.status}`);
    return problem(new TextDecoder().decode(body));
  } catch (e) {
    console.error(`[rust] ${page}: ${e instanceof Error ? e.message : e}`);
    return problem("");
  }
}

/** "Refresh now" has to reach Rust, which remembers the prices. False if it didn't answer. */
export async function refreshRust(): Promise<boolean> {
  try {
    return (await call("/api/desk/refresh", { method: "POST", signal: AbortSignal.timeout(10_000) })).ok;
  } catch (e) {
    console.error("[rust] refresh:", e instanceof Error ? e.message : e);
    return false;
  }
}
