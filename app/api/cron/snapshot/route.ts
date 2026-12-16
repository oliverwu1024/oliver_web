import { connection } from "next/server";
import { bearerMatches } from "@/lib/bearer";
import { askRust, rustDoes } from "@/lib/desk/rust-jobs";
import { takeSnapshot } from "@/lib/portfolio/snapshots";

// Zerion (sequential) + BTC address scan can take a while.
export const maxDuration = 60;

/**
 * The worker saves every 6 hours. This is a second chance once a day, in case
 * it is down, called by Vercel Cron (see vercel.json), which sends
 * `Authorization: Bearer $CRON_SECRET`. Anything else gets a 404.
 * The response never contains amounts.
 */
export async function GET(req: Request) {
  await connection();
  if (!bearerMatches(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Not Found", { status: 404 });
  }
  try {
    const result = (rustDoes("snapshot") ? await askRust("snapshot") : null) ?? (await takeSnapshot());
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.error("[snapshot]", e instanceof Error ? e.message : e);
    return Response.json({ status: "error" }, { status: 500 });
  }
}
