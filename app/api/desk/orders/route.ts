import { cancelOrder, cancelScheduled, confirmBuy, lookupStock, reviewBuy } from "@/app/portfolio/stocks/order-actions";
import { respond, respondToPost } from "@/lib/desk/respond";
import { toForm } from "@/lib/desk/form";
import { inRust } from "@/lib/desk/rust-server";
import { isStep, orderInRust } from "@/lib/desk/rust-stocks";

export const maxDuration = 60;

/** What the buy page shows about a stock: ?symbol=VOO. Places nothing. */
export const GET = (req: Request) => respond(() => lookupStock(new URL(req.url).searchParams.get("symbol") ?? ""), req);

/**
 * The same two steps as the current site: "review" checks an order and keeps
 * it on the server, "confirm" sends that exact one by its id. Nothing else in
 * a confirm request is read, so it can't change what is bought.
 */
export const POST = (req: Request) =>
  respondToPost(req, async () => {
    const body = (await req.json().catch(() => null)) as { do?: unknown; id?: unknown; order?: unknown } | null;
    const id = typeof body?.id === "string" ? body.id : "";
    if (inRust("buying")) return isStep(body?.do) ? orderInRust(body.do, id, body.order) : null;
    switch (body?.do) {
      case "review": return reviewBuy({ step: "form" }, toForm(body.order));
      case "confirm": return confirmBuy(id);
      case "cancel": return cancelOrder(id);
      case "cancel-scheduled": return cancelScheduled(id);
      default: return null;
    }
  });
