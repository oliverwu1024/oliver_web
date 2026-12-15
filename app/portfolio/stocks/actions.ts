"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { isOwner } from "@/lib/portfolio/access";
import type { ActionState } from "@/lib/portfolio/cash-shared";
import { forgetPositions, getBrokerage } from "@/lib/schwab/brokerage";
import { callbackUrl, disconnect, exchangeCode, schwabGet, schwabPreviewOrder } from "@/lib/schwab/oauth";
import { askPrice, marketBuy, orderLimitUsd, parseOrderInput, readPreview, sharesFor, type PreviewResult } from "@/lib/schwab/order";
import { STATE_COOKIE, stateMatches } from "@/lib/schwab/state";

/** For a 127.0.0.1 callback: the owner pastes the address Schwab sent them to. */
export async function finishSignIn(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return { ok: false, message: "Not found." };
  const jar = await cookies();
  let url: URL;
  try {
    url = new URL(String(fd.get("url") ?? "").trim().slice(0, 4000));
  } catch {
    return { ok: false, message: "Paste the whole address, starting with https://" };
  }
  const code = url.searchParams.get("code");
  if (url.origin !== new URL(callbackUrl()).origin || !code || !stateMatches(jar.get(STATE_COOKIE)?.value, url.searchParams.get("state"))) {
    return { ok: false, message: "That address isn't from this sign-in. Press Connect Schwab and try again." };
  }
  jar.delete(STATE_COOKIE);
  const ok = await exchangeCode(code).catch(() => false);
  if (!ok) return { ok: false, message: "Schwab refused the code. Codes expire within seconds, so try again a bit faster." };
  revalidatePath("/portfolio", "layout");
  return { ok: true, message: "Connected." };
}

export async function disconnectSchwab(): Promise<void> {
  if (!(await isOwner())) return;
  await disconnect();
  await forgetPositions();
  revalidatePath("/portfolio", "layout");
}

export interface OrderCheck extends PreviewResult {
  label: string;
}
export type PreviewState =
  | { ok: false; message?: string }
  | { ok: true; symbol: string; amountUsd: number; priceUsd: number; overCash: boolean; checks: OrderCheck[] };

/** Ask Schwab which kinds of market buy it would accept. Places nothing. */
export async function previewBuy(_: PreviewState, fd: FormData): Promise<PreviewState> {
  if (!(await isOwner())) return { ok: false, message: "Not found." };
  const b = await getBrokerage();
  if (b.status !== "ok" || !b.data) return { ok: false, message: "Connect Schwab first." };
  const field = (k: string) => String(fd.get(k) ?? "").slice(0, 20);
  const input = parseOrderInput({ symbol: field("symbol"), amount: field("amount") }, orderLimitUsd(), Infinity); // a preview spends nothing
  if (typeof input === "string") return { ok: false, message: input };

  try {
    const { symbol, amountUsd } = input;
    const accounts = (await schwabGet("/trader/v1/accounts/accountNumbers")) as { hashValue?: unknown }[];
    if (!Array.isArray(accounts) || accounts.length !== 1) return { ok: false, message: "This works with exactly one Schwab account for now." };
    const hash = String(accounts[0].hashValue ?? "");
    const priceUsd = askPrice(await schwabGet(`/marketdata/v1/quotes?symbols=${encodeURIComponent(symbol.replace(".", "/"))}&fields=quote`), symbol);
    const shares = sharesFor(amountUsd, priceUsd);

    const orders = [
      { label: `Part of a share (${shares} shares)`, order: marketBuy(symbol, shares) },
      { label: `Dollar amount ($${amountUsd})`, order: marketBuy(symbol, amountUsd, "DOLLARS") },
      { label: "One whole share, for comparison", order: marketBuy(symbol, 1) },
    ];
    const checks: OrderCheck[] = [];
    for (const { label, order } of orders) {
      const { status, body } = await schwabPreviewOrder(hash, order);
      checks.push({ label, ...readPreview(status, body) });
    }
    return { ok: true, symbol, amountUsd, priceUsd, overCash: amountUsd > b.data.cashUsd, checks };
  } catch (e) {
    console.error("[schwab preview]", e instanceof Error ? e.message : e);
    return { ok: false, message: e instanceof Error ? `${e.message}.` : "The check failed." };
  }
}
