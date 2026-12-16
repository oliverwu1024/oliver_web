import { revalidateTag } from "next/cache";
import { connection } from "next/server";
import { refreshRust } from "@/lib/desk/rust-pages";
import { isOwner } from "@/lib/portfolio/access";
import { MARKET_DATA_TAG } from "@/lib/portfolio/redis";
import { acquireRefreshSlot } from "@/lib/portfolio/refresh";

const notFound = () => new Response("Not Found", { status: 404 });

/**
 * "Refresh now": expires every cached market-data fetch. The client then
 * calls router.refresh() to re-render whichever page it is on.
 * A route handler (not a server action) so the response never carries a
 * re-rendered page tree. Owner-only and same-origin only; 404 otherwise.
 */
export async function POST(req: Request) {
  await connection();
  const origin = req.headers.get("origin");
  if (!origin || origin !== new URL(req.url).origin) return notFound();
  if (!(await isOwner())) return notFound();

  const wait = await acquireRefreshSlot();
  if (wait !== null) {
    return Response.json(
      { ok: false, message: `Just refreshed — try again in ${wait}s` },
      { headers: { "cache-control": "no-store" } },
    );
  }
  revalidateTag(MARKET_DATA_TAG, { expire: 0 });
  if (!(await refreshRust())) return Response.json({ ok: false, message: "The server isn't answering. Try again in a minute." }, { headers: { "cache-control": "no-store" } });
  return Response.json({ ok: true, message: "Refreshed" }, { headers: { "cache-control": "no-store" } });
}
