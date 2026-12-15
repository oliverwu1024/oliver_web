"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { isOwner } from "@/lib/portfolio/access";
import type { ActionState } from "@/lib/portfolio/cash-shared";
import { forgetPositions } from "@/lib/schwab/brokerage";
import { callbackUrl, disconnect, exchangeCode } from "@/lib/schwab/oauth";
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
