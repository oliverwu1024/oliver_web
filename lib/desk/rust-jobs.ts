import "server-only";
import { isBriefKind, type BriefKind } from "@/lib/ai/briefs-shared";
import { rustServer } from "./rust-server";
import { shareSettings } from "./server-settings";

/**
 * Hands work to the Rust server, which does all of it. Everything still arrives
 * at the site first, which checks who is asking. Buying and the Schwab sign-in
 * are in rust-stocks.ts. The "orders" job takes no input: it can only send what
 * the owner confirmed and scheduled.
 */
const JOBS = ["alerts", "bot", "orders", "snapshot", "backup"] as const;
type Job = (typeof JOBS)[number] | BriefKind;

export const isJob = (job: string): job is Job => JOBS.some((j) => j === job) || isBriefKind(job);

async function post(path: string, body: unknown, ms: number): Promise<unknown> {
  const { url, secret } = rustServer();
  const res = await fetch(`${url}${path}`, {
    method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(ms),
  });
  if (!res.ok) throw new Error(`Rust ${path} responded ${res.status}`);
  return await res.json();
}

/** Runs a scheduled job. Throws if Rust didn't say it was done, and the worker tries again later if it should. */
export async function askRust(job: Job): Promise<object> {
  if (job !== "bot") await shareSettings().catch((e) => console.warn("[settings]", e));
  const { status, alerts, partial } = (await post(`/api/jobs/${job}`, null, isBriefKind(job) ? 280_000 : 120_000)) as Record<string, unknown>;
  return { status, ...(alerts === undefined ? {} : { alerts }), ...(partial === undefined ? {} : { partial }), by: "rust" };
}

/** Changes Rust makes. The few it doesn't, like the Schwab sign-in, stay here (schwab-sign-in.ts). */
export const RUST_CHANGES = ["watch", "unwatch", "journal", "journal-delete", "cash-add", "cash-save", "cash-delete", "alerts", "alert-add", "alert-remove", "alert-test", "targets", "arrange", "brief", "ask", "chat-send", "chat-delete", "snapshot"];

export async function changeInRust(name: string, body: unknown): Promise<unknown> {
  if (!RUST_CHANGES.includes(name)) return null;
  try {
    return await post(`/api/desk/act/${name}`, body, 285_000);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return { ok: false, message: "That didn't finish. Check whether it was saved before trying again." };
  }
}

/** One Telegram message from the owner, answered by Rust. Anything else is ignored. */
export async function telegramInRust(update: unknown, text: string | null): Promise<unknown> {
  if (!text) return { status: "ignored" };
  return post("/api/telegram/handle", update, 285_000);
}
