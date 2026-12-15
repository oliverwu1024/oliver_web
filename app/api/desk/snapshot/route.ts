import { respondToPost } from "@/lib/desk/respond";
import { takeSnapshot } from "@/lib/portfolio/snapshots";

export const maxDuration = 60;

/** Save (or update) today's point on the net worth chart. */
export const POST = (req: Request) =>
  respondToPost(req, async () => {
    const r = await takeSnapshot();
    return r.status === "skipped" ? { ok: false, message: r.reason } : { ok: true, message: r.partial ? "Saved, but some sources were missing" : "Saved" };
  });
