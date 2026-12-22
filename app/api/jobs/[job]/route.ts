import { connection } from "next/server";
import { bearerMatches } from "@/lib/bearer";
import { askRust, isJob } from "@/lib/desk/rust-jobs";
import { rotateKeys } from "@/lib/portfolio/maintenance";
import { keyFingerprintMatches } from "@/lib/portfolio/secure-store";

export const maxDuration = 300;

const notFound = () => new Response("Not Found", { status: 404 });

/**
 * Scheduled jobs, called by the Railway worker (worker/) with
 * `Authorization: Bearer $JOBS_SECRET`. Anything else gets a 404.
 * The Rust server does each job, apart from the two about the encryption key.
 * "orders" takes no input: it can only run what the owner already scheduled.
 * Responses carry a status only, never portfolio data.
 */
export async function POST(req: Request, ctx: { params: Promise<{ job: string }> }) {
  await connection();
  if (!bearerMatches(req.headers.get("authorization"), process.env.JOBS_SECRET?.trim())) return notFound();
  const { job } = await ctx.params;
  if (job !== "key-check" && job !== "rotate-key" && !isJob(job)) return notFound();

  const reply = (body: object, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (job === "key-check") {
    const body = (await req.json().catch(() => null)) as { fingerprint?: unknown } | null;
    return reply({ status: keyFingerprintMatches(body?.fingerprint) ? "same" : "different" });
  }
  try {
    return reply(job === "rotate-key" ? await rotateKeys() : await askRust(job));
  } catch (e) {
    console.error(`[job:${job}]`, e instanceof Error ? e.message : e);
    return reply({ status: "error" }, 500);
  }
}
