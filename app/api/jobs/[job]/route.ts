import { connection } from "next/server";
import { isBriefKind } from "@/lib/ai/briefs-shared";
import { runAlerts } from "@/lib/alerts/run";
import { runBotAlerts } from "@/lib/alerts/run-bot";
import { bearerMatches } from "@/lib/bearer";
import { askRust, rustDoes } from "@/lib/desk/rust-jobs";
import { rustOnly } from "@/lib/desk/rust-server";
import { rotateKeys, sendBackup } from "@/lib/portfolio/maintenance";
import { takeSnapshot } from "@/lib/portfolio/snapshots";
import { keyFingerprintMatches } from "@/lib/portfolio/secure-store";
import { telegramConfigured } from "@/lib/telegram/api";
import { runScheduled } from "@/lib/schwab/scheduled";
import { runBriefJob } from "@/lib/telegram/briefs";

export const maxDuration = 300;

const notFound = () => new Response("Not Found", { status: 404 });

/**
 * Scheduled jobs, called by the Railway worker (worker/) with
 * `Authorization: Bearer $JOBS_SECRET`. Anything else gets a 404.
 * "orders" takes no input: it can only run what the owner already scheduled.
 * Responses carry a status only, never portfolio data.
 */
export async function POST(req: Request, ctx: { params: Promise<{ job: string }> }) {
  await connection();
  if (!bearerMatches(req.headers.get("authorization"), process.env.JOBS_SECRET?.trim())) return notFound();
  const { job } = await ctx.params;
  if (job !== "alerts" && job !== "orders" && job !== "bot" && job !== "key-check" && job !== "rotate-key" && job !== "backup" && job !== "snapshot" && !isBriefKind(job)) return notFound();

  const reply = (body: object, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (job === "key-check") {
    const body = (await req.json().catch(() => null)) as { fingerprint?: unknown } | null;
    return reply({ status: keyFingerprintMatches(body?.fingerprint) ? "same" : "different" });
  }
  if (!rustOnly() && !telegramConfigured()) return reply({ status: "telegram-not-configured" }, 503);
  try {
    const done = rustDoes(job) ? await askRust(job) : null;
    if (done) return reply(done);
    if (job === "alerts") return reply({ status: "ok", alerts: await runAlerts() });
    if (job === "rotate-key") return reply(await rotateKeys());
    if (job === "backup") return reply({ status: await sendBackup() });
    if (job === "snapshot") {
      const r = await takeSnapshot();
      return reply({ status: r.status, ...(r.status === "saved" ? { partial: r.partial } : {}) });
    }
    if (job === "bot") return reply({ status: (await runBotAlerts()) > 0 ? "sent" : "idle" });
    if (job === "orders") return reply({ status: (await runScheduled()) > 0 ? "ran" : "idle" });
    return reply({ status: await runBriefJob(job) });
  } catch (e) {
    console.error(`[job:${job}]`, e instanceof Error ? e.message : e);
    return reply({ status: "error" }, 500);
  }
}
