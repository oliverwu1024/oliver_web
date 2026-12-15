import "server-only";
import { getBrokerage } from "@/lib/schwab/brokerage";
import { syncOrders } from "@/lib/schwab/orders";
import { rustServer } from "./rust-server";

/**
 * Which scheduled jobs the Rust server does instead of this site. RUST_JOBS is
 * a list like "bot,alerts", and empty means none. The worker keeps calling the
 * site, and each call is answered by one of the two, so nothing is sent twice.
 */
const CAN_MOVE = ["alerts", "bot"] as const;
type Job = (typeof CAN_MOVE)[number];

export function rustDoes(job: string): job is Job {
  const chosen = (process.env.RUST_JOBS ?? "").split(",").map((j) => j.trim());
  return CAN_MOVE.some((j) => j === job) && chosen.includes(job);
}

/**
 * Null means Rust didn't do it and the site should. Both keep what was sent in
 * the same place, so the site doesn't repeat what Rust already announced, and
 * a warning about a liquidation isn't lost because one server is down.
 */
export async function askRust(job: Job): Promise<object | null> {
  try {
    if (job === "alerts") {
      // These need the Schwab sign-in, which only this site may renew. Rust then reads with it.
      await syncOrders().catch((e) => console.warn("[orders]", e));
      await getBrokerage();
    }
    const { url, secret } = rustServer();
    const res = await fetch(`${url}/api/jobs/${job}`, {
      method: "POST", headers: { authorization: `Bearer ${secret}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`responded ${res.status}`);
    const { status, alerts } = (await res.json()) as { status?: unknown; alerts?: unknown };
    return { status, ...(alerts === undefined ? {} : { alerts }), by: "rust" };
  } catch (e) {
    console.error(`[rust:${job}] the site does it instead:`, e instanceof Error ? e.message : e);
    return null;
  }
}
