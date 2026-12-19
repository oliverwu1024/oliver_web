import "server-only";
import { isBriefKind, type BriefKind } from "@/lib/ai/briefs-shared";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { syncOrders } from "@/lib/schwab/orders";
import { inRust, rustOnly, rustServer } from "./rust-server";
import { shareSettings } from "./server-settings";

/**
 * Hands work to the Rust server. Everything still arrives at the site, and each
 * request is answered by one of the two, so nothing happens twice. What the
 * owner does to buy, and the Schwab sign-in, are in rust-stocks.ts. The "orders"
 * job takes no input: it can only send what the owner confirmed and scheduled.
 */
type Job = "alerts" | "bot" | "orders" | "snapshot" | "backup" | BriefKind;

const isJob = (job: string): job is Job => ["alerts", "bot", "orders", "snapshot", "backup"].includes(job) || isBriefKind(job);
export const rustDoes = (job: string): job is Job => isJob(job) && inRust(isBriefKind(job) ? "briefs" : job === "orders" ? "buying" : job);

/** Rust was asked and may have done it, or part of it. Doing it here too could do it twice. */
export class Unclear extends Error {}

/** Rust didn't do it. Null lets the site do it instead, unless it isn't allowed to. */
function notDone(why: string): null {
  console.error(`[rust] ${why}`);
  if (rustOnly()) throw new Unclear(why);
  return null;
}

/** Replies that mean Rust never started: it isn't set up for this, or it isn't running. */
const NOT_STARTED = [404, 502, 503];

/** Null when Rust never started. Throws Unclear when it may have. */
async function post(path: string, body: unknown, ms: number): Promise<unknown> {
  let server: { url: string; secret: string };
  try {
    server = rustServer();
  } catch (e) {
    return notDone(`${path}: ${e instanceof Error ? e.message : e}`);
  }
  try {
    const res = await fetch(`${server.url}${path}`, {
      method: "POST", headers: { authorization: `Bearer ${server.secret}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}),
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(ms),
    });
    if (NOT_STARTED.includes(res.status)) return notDone(`${path} responded ${res.status}`);
    if (!res.ok) throw new Error(`responded ${res.status}`);
    return await res.json();
  } catch (e) {
    if (e instanceof Unclear) throw e;
    throw new Unclear(`Rust ${path}: ${e instanceof Error ? e.message : e}`);
  }
}

/** Until "stocks" moves, only this site can renew the Schwab sign-in that Rust reads with. */
const renewSchwab = async () => inRust("stocks") || getBrokerage().catch((e) => console.warn("[schwab]", e));

/**
 * Null means the site should do the job instead. That is whenever Rust fails,
 * because doing these again is harmless: both sides keep what was sent in the
 * same place, and a warning isn't lost because one server is down. A brief is
 * different. A second one costs money, so if Rust may still be writing it this
 * throws, and the worker asks again a minute later.
 */
export async function askRust(job: Job): Promise<object | null> {
  if (job !== "bot") {
    if (job === "alerts" && !inRust("stocks")) await syncOrders().catch((e) => console.warn("[orders]", e));
    await Promise.all([renewSchwab(), shareSettings().catch((e) => console.warn("[settings]", e))]);
  }
  try {
    const done = (await post(`/api/jobs/${job}`, null, isBriefKind(job) ? 280_000 : 120_000)) as Record<string, unknown> | null;
    if (!done) return null;
    const { status, alerts, partial } = done;
    return { status, ...(alerts === undefined ? {} : { alerts }), ...(partial === undefined ? {} : { partial }), by: "rust" };
  } catch (e) {
    if (isBriefKind(job) || rustOnly()) throw e;
    console.error(`[rust:${job}] the site does it instead:`, e instanceof Error ? e.message : e);
    return null;
  }
}

/** Changes Rust can make. Anything else, like the Schwab sign-in, stays here. */
const CHANGES = ["watch", "unwatch", "journal", "journal-delete", "cash-add", "cash-save", "cash-delete", "alerts", "alert-add", "alert-remove", "alert-test", "targets", "arrange", "brief", "ask", "chat-send", "chat-delete", "snapshot"];

/** Null means the site should make the change. Never both, or a buy could be logged twice. */
export async function changeInRust(name: string, body: unknown): Promise<unknown> {
  if (!inRust("changes") || !CHANGES.includes(name)) return null;
  if (["brief", "ask", "chat-send", "snapshot"].includes(name)) await renewSchwab();
  try {
    return await post(`/api/desk/act/${name}`, body, 285_000);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return { ok: false, message: "That didn't finish. Check whether it was saved before trying again." };
  }
}

/** Null means the site should answer. It answers /orders until "stocks" moves, because that asks Schwab how they are going. */
export async function telegramInRust(update: unknown, text: string | null): Promise<unknown> {
  if (rustOnly() && !text) return { status: "ignored" };
  if (!inRust("telegram") || !text || (!inRust("stocks") && /^\/orders\b/i.test(text))) return null;
  await renewSchwab();
  return post("/api/telegram/handle", update, 285_000);
}
