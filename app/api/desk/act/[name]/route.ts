import { addLevel, removeLevel, sendTest, updateAlerts } from "@/app/portfolio/alerts/actions";
import { createBrief } from "@/app/portfolio/briefs/actions";
import { addAccount, deleteAccount, updateAccount } from "@/app/portfolio/cash/actions";
import { askClaude, updateTargets } from "@/app/portfolio/insights/actions";
import { deleteBuy, saveBuy, unwatch, watch } from "@/app/portfolio/journal/actions";
import { disconnectSchwab, finishSignIn, saveStockOrder } from "@/app/portfolio/stocks/actions";
import { changeInRust } from "@/lib/desk/rust-jobs";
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
  journal: (f) => saveBuy(fresh, f),
  "journal-delete": (f) => deleteBuy(text(f, "id")),
  "cash-add": (f) => addAccount(fresh, f),
  "cash-save": (f) => updateAccount(fresh, f),
  "cash-delete": (f) => deleteAccount(text(f, "id")),
  alerts: (f) => updateAlerts(fresh, f),
  "alert-add": (f) => addLevel(fresh, f),
  "alert-remove": (f) => done(removeLevel(text(f, "id")), "Removed."),
  "alert-test": () => sendTest(),
  targets: (f) => updateTargets(fresh, f),
  brief: (f) => createBrief(fresh, f),
  ask: (_, body) => askClaude(turnsIn(body)),
  // Saved chats live on the Rust server only.
  "chat-send": async () => ({ ok: false, message: "Saved chats need the Rust server, which isn't answering. Try again in a minute." }),
  "chat-delete": async () => ({ ok: false, message: "Saved chats need the Rust server, which isn't answering. Nothing was deleted." }),
  arrange: (f) => saveStockOrder(fresh, f),
  "schwab-finish": (f) => finishSignIn(fresh, f),
  "schwab-disconnect": () => done(disconnectSchwab(), "Disconnected."),
};

export const POST = (req: Request, { params }: { params: Promise<{ name: string }> }) =>
  respondToPost(req, async () => {
    const { name } = await params;
    const act = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
    if (!act) return null;
    const body: unknown = await req.json().catch(() => null);
    return (await changeInRust(name, body)) ?? act(toForm(body), body);
  });
