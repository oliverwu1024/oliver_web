import { fromRust, respondToPost } from "@/lib/desk/respond";
import { isStep, orderInRust } from "@/lib/desk/rust-stocks";

export const maxDuration = 60;

/** What the buy page shows about a stock: ?symbol=VOO. Answered by the Rust server. Places nothing. */
export const GET = fromRust;

/**
 * Two steps: "review" checks an order and keeps it on the server, "confirm"
 * sends that exact one by its id. Nothing else in a confirm request is read,
 * so it can't change what is bought. Only the Rust server buys.
 */
export const POST = (req: Request) =>
  respondToPost(req, async () => {
    const body = (await req.json().catch(() => null)) as { do?: unknown; id?: unknown; order?: unknown } | null;
    const id = typeof body?.id === "string" ? body.id : "";
    return isStep(body?.do) ? orderInRust(body.do, id, body.order) : null;
  });
