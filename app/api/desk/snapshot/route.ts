import { changeInRust } from "@/lib/desk/rust-jobs";
import { respondToPost } from "@/lib/desk/respond";

export const maxDuration = 60;

/** Save a point now, or update the one from the last few hours, on the net worth chart. */
export const POST = (req: Request) => respondToPost(req, () => changeInRust("snapshot", null));
