import { changeInRust } from "@/lib/desk/rust-jobs";
import { respondToPost } from "@/lib/desk/respond";
import { takeSnapshot } from "@/lib/portfolio/snapshots";

export const maxDuration = 60;

/** Save a point now, or update the one from the last few hours, on the net worth chart. */
export const POST = (req: Request) =>
  respondToPost(req, async () => {
    const done = await changeInRust("snapshot", null);
    if (done) return done;
    const r = await takeSnapshot();
    return r.status === "skipped" ? { ok: false, message: r.reason } : { ok: true, message: r.partial ? "Saved, but some sources were missing" : "Saved" };
  });
