import { createBrief } from "@/app/portfolio/briefs/actions";
import { askClaude, updateTargets } from "@/app/portfolio/insights/actions";
import { unwatch, watch } from "@/app/portfolio/journal/actions";
import { disconnectSchwab, finishSignIn } from "@/app/portfolio/stocks/actions";
import { toForm } from "@/lib/desk/form";
import { respondToPost } from "@/lib/desk/respond";
import type { ChatTurn } from "@/lib/ai/chat";
import type { ActionState } from "@/lib/portfolio/cash-shared";

export const maxDuration = 300; // writing a brief can take minutes

const fresh: ActionState = { ok: false };
const text = (f: FormData, k: string) => String(f.get(k) ?? "");
const done = async (work: Promise<void>, message: string): Promise<ActionState> => (await work, { ok: true, message });

/** Earlier questions and answers, with anything malformed dropped. */
function turnsIn(body: unknown): ChatTurn[] {
  const turns = (body as { turns?: unknown } | null)?.turns;
  return (Array.isArray(turns) ? turns : []).flatMap((t) =>
    (t?.role === "user" || t?.role === "assistant") && typeof t.text === "string" ? [{ role: t.role, text: t.text.slice(0, 20_000) }] : []);
}

/** Everything the desk can change, apart from buying, which has its own address and its own checks. */
const ACTIONS: Record<string, (f: FormData, body: unknown) => Promise<unknown>> = {
  watch: (f) => watch(fresh, f),
  unwatch: (f) => done(unwatch(text(f, "market"), text(f, "symbol")), "Removed from your watchlist."),
  targets: (f) => updateTargets(fresh, f),
  brief: (f) => createBrief(fresh, f),
  ask: (_, body) => askClaude(turnsIn(body)),
  "schwab-finish": (f) => finishSignIn(fresh, f),
  "schwab-disconnect": () => done(disconnectSchwab(), "Disconnected."),
};

export const POST = (req: Request, { params }: { params: Promise<{ name: string }> }) =>
  respondToPost(req, async () => {
    const { name } = await params;
    const act = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
    if (!act) return null;
    const body: unknown = await req.json().catch(() => null);
    return act(toForm(body), body);
  });
