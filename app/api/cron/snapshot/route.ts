import { connection } from "next/server";
import { bearerMatches } from "@/lib/bearer";
import { askRust } from "@/lib/desk/rust-jobs";

export const maxDuration = 300;

/**
 * The worker saves every 6 hours. This is a second chance once a day, in case
 * it is down, called by Vercel Cron (see vercel.json), which sends
 * `Authorization: Bearer $CRON_SECRET`. Anything else gets a 404.
 * The Rust server saves it. The response never contains amounts.
 */
export async function GET(req: Request) {
  await connection();
  if (!bearerMatches(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Not Found", { status: 404 });
  }
  try {
    return Response.json(await askRust("snapshot"), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.error("[snapshot]", e instanceof Error ? e.message : e);
    return Response.json({ status: "error" }, { status: 500 });
  }
}
