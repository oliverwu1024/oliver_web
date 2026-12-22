"use server";

import { revalidatePath } from "next/cache";
import { parseBuy, type BuyInput } from "@/lib/journal/journal";
import { loadWatchlist, putBuy, removeBuy, saveWatchlist } from "@/lib/journal/store";
import { addWatch } from "@/lib/journal/watchlist";
import { isMarket } from "@/lib/market/types";
import { isOwner } from "@/lib/portfolio/access";
import type { ActionState } from "@/lib/portfolio/cash-shared";
import { melbourneDate } from "@/lib/portfolio/snapshots";

/** Server actions are public POST endpoints — every one re-checks the owner. */
const DENIED: ActionState = { ok: false, message: "Not found." };

function done(message: string): ActionState {
  revalidatePath("/portfolio", "layout");
  return { ok: true, message };
}

/** Add a buy, or save changes to one when the form carries an `id`. */
export async function saveBuy(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  const f = (k: string, max = 40) => String(fd.get(k) ?? "").trim().slice(0, max);
  const raw: Record<keyof BuyInput, string> = {
    market: f("market"), symbol: f("symbol"), date: f("date"), qty: f("qty"),
    price: f("price"), fees: f("fees"), currency: f("currency"), thesis: f("thesis", 1000),
  };
  const parsed = parseBuy(raw, melbourneDate());
  if (typeof parsed === "string") return { ok: false, message: parsed };
  const id = f("id", 64) || undefined;
  const error = await putBuy(parsed, id);
  return error ? { ok: false, message: error } : done(id ? "Saved." : `Logged ${parsed.symbol}.`);
}

export async function deleteBuy(id: string): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  return (await removeBuy(String(id))) ? done("Deleted.") : { ok: false, message: "That buy no longer exists." };
}

export async function watch(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  const market = fd.get("market");
  if (!isMarket(market)) return { ok: false, message: "Pick crypto or stock." };
  const next = addWatch(await loadWatchlist(), market, String(fd.get("symbol") ?? "").slice(0, 20));
  if (typeof next === "string") return { ok: false, message: next };
  await saveWatchlist(next);
  return done(`Watching ${next[next.length - 1].symbol}.`);
}

export async function unwatch(market: string, symbol: string): Promise<void> {
  if (!(await isOwner())) return;
  const list = await loadWatchlist();
  await saveWatchlist(list.filter((w) => !(w.market === market && w.symbol === symbol)));
  revalidatePath("/portfolio", "layout");
}
