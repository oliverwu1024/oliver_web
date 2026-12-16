import "server-only";
import { isBriefKind, type BriefKind } from "@/lib/ai/briefs-shared";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { syncOrders } from "@/lib/schwab/orders";
import { rustServer } from "./rust-server";
import { shareSettings } from "./server-settings";

/**
 * Which scheduled jobs the Rust server does instead of this site. RUST_JOBS is
 * a list like "bot,alerts,briefs", and empty means none. The worker keeps
 * calling the site, and each call is answered by one of the two, so nothing is
 * sent twice. Orders aren't on the list and can't move this way.
 */
type Job = "alerts" | "bot" | BriefKind;

export function rustDoes(job: string): job is Job {
  const chosen = (process.env.RUST_JOBS ?? "").split(",").map((j) => j.trim());
  return job === "alerts" || job === "bot" ? chosen.includes(job) : isBriefKind(job) && chosen.includes("briefs");
}

/** Replies that mean Rust never started: it isn't set up for this, or it isn't running. */
const NOT_STARTED = [404, 502, 503];

/**
 * Null means the site should do the job instead. Alerts: whenever Rust fails.
 * Both sides keep what was sent in the same place, so nothing repeats, and a
 * warning isn't lost because one server is down. Briefs: only if Rust never
 * started, because it may still be writing one, and a second one costs money.
 * Then this throws, and the worker asks again a minute later.
 */
export async function askRust(job: Job): Promise<object | null> {
  let started = false;
  try {
    const { url, secret } = rustServer();
    if (job !== "bot") {
      // These need the Schwab sign-in, which only this site may renew. Rust then reads with it.
      if (job === "alerts") await syncOrders().catch((e) => console.warn("[orders]", e));
      await Promise.all([getBrokerage(), shareSettings().catch((e) => console.warn("[settings]", e))]);
    }
    started = true;
    const res = await fetch(`${url}/api/jobs/${job}`, {
      method: "POST", headers: { authorization: `Bearer ${secret}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(isBriefKind(job) ? 280_000 : 120_000),
    });
    if (NOT_STARTED.includes(res.status)) started = false;
    if (!res.ok) throw new Error(`responded ${res.status}`);
    const { status, alerts } = (await res.json()) as { status?: unknown; alerts?: unknown };
    return { status, ...(alerts === undefined ? {} : { alerts }), by: "rust" };
  } catch (e) {
    const why = e instanceof Error ? e.message : e;
    if (started && isBriefKind(job)) throw new Error(`Rust didn't finish the brief: ${why}`);
    console.error(`[rust:${job}] the site does it instead:`, why);
    return null;
  }
}
