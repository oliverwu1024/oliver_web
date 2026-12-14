import { timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { takeSnapshot } from "@/lib/portfolio/snapshots";

// Zerion (sequential) + BTC address scan can take a while.
export const maxDuration = 60;

function authorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Called once a day by Vercel Cron (see vercel.json), which sends
 * `Authorization: Bearer $CRON_SECRET`. Anything else gets a 404.
 * The response never contains amounts.
 */
export async function GET(req: Request) {
  await connection();
  if (!authorized(req.headers.get("authorization"))) {
    return new Response("Not Found", { status: 404 });
  }
  try {
    const result = await takeSnapshot();
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.error("[snapshot]", e instanceof Error ? e.message : e);
    return Response.json({ status: "error" }, { status: 500 });
  }
}
