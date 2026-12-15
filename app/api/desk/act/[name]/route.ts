import { unwatch, watch } from "@/app/portfolio/journal/actions";
import { disconnectSchwab, finishSignIn } from "@/app/portfolio/stocks/actions";
import { toForm } from "@/lib/desk/form";
import { respondToPost } from "@/lib/desk/respond";
import type { ActionState } from "@/lib/portfolio/cash-shared";

export const maxDuration = 300; // writing a brief can take minutes

const fresh: ActionState = { ok: false };
const text = (f: FormData, k: string) => String(f.get(k) ?? "");
const done = async (work: Promise<void>, message: string): Promise<ActionState> => (await work, { ok: true, message });

/** Everything the desk can change, apart from buying, which has its own address and its own checks. */
const ACTIONS: Record<string, (f: FormData) => Promise<unknown>> = {
  watch: (f) => watch(fresh, f),
  unwatch: (f) => done(unwatch(text(f, "market"), text(f, "symbol")), "Removed from your watchlist."),
  "schwab-finish": (f) => finishSignIn(fresh, f),
  "schwab-disconnect": () => done(disconnectSchwab(), "Disconnected."),
};

export const POST = (req: Request, { params }: { params: Promise<{ name: string }> }) =>
  respondToPost(req, async () => {
    const { name } = await params;
    const act = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
    return act ? act(toForm(await req.json().catch(() => null))) : null;
  });
