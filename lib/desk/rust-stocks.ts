import "server-only";
import type { ConfirmState, ReviewState } from "@/app/portfolio/stocks/order-actions";
import { authorizeUrl, disconnect, exchangeCode } from "@/lib/schwab/oauth";
import { forgetPositions } from "@/lib/schwab/brokerage";
import { inRust, rustOnly, rustServer } from "./rust-server";
import { shareSettings } from "./server-settings";

/**
 * Schwab through the Rust server: the sign-in when "stocks" is in RUST_JOBS, and
 * buying when "buying" is. Check the owner, and that the request came from this
 * site, before calling any of these.
 */
async function post<T>(path: string, body: unknown, ms: number): Promise<T> {
  const { url, secret } = rustServer();
  const res = await fetch(`${url}${path}`, {
    method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(body),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(ms),
  });
  const answer = (await res.json()) as T & { status?: unknown };
  if (res.status === 503 && answer.status === "not-ready") throw new NotReady("Rust isn't set up for this");
  if (!res.ok) throw new Error(`Rust ${path} responded ${res.status}`);
  return answer;
}

/** Rust said itself that it did nothing. Any other failure leaves that open. */
class NotReady extends Error {}

const note = (e: unknown) => console.error("[rust]", e instanceof Error ? e.message : e);

/** Where to send the owner to sign in at Schwab. */
export async function schwabSignInUrl(state: string): Promise<string> {
  if (inRust("stocks")) {
    try {
      await shareSettings();
      return (await post<{ url: string }>("/api/schwab/start", { state }, 10_000)).url;
    } catch (e) {
      note(e);
      if (rustOnly()) throw e; // otherwise either of the two can do this, with the same result
    }
  }
  return authorizeUrl(state);
}

/** False if Schwab refused the code. It works once, so only one of the two may try it. */
export async function finishSchwabSignIn(code: string): Promise<boolean> {
  if (!inRust("stocks")) return exchangeCode(code);
  try {
    return (await post<{ ok: boolean }>("/api/schwab/finish", { code }, 20_000)).ok === true;
  } catch (e) {
    if (e instanceof NotReady && !rustOnly()) return exchangeCode(code);
    throw e;
  }
}

/** Forgetting it twice is harmless, so the site always makes sure. */
export async function disconnectFromSchwab(): Promise<void> {
  if (rustOnly()) return void (await post("/api/schwab/disconnect", {}, 15_000));
  if (inRust("stocks")) await post("/api/schwab/disconnect", {}, 15_000).catch(note);
  await disconnect();
  await forgetPositions();
}

const STEPS = ["review", "confirm", "cancel", "cancel-scheduled", "list-confirm", "list-stop"] as const;
type Step = (typeof STEPS)[number];
export const isStep = (v: unknown): v is Step => STEPS.some((s) => s === v);

const UNCLEAR = "There was no clear answer, so this may or may not have gone through. Check your orders here and at Schwab before trying again.";

/**
 * One of the owner's steps, done by Rust and never by both. If Rust doesn't
 * answer, the site does NOT do it instead: an order could then be bought twice.
 */
export async function orderInRust(step: Step, id: string, order: unknown): Promise<ReviewState | ConfirmState> {
  const nothing = (message: string): ReviewState | ConfirmState => (step === "review" ? { step: "form", message } : { done: false, ok: false, message });
  if (step === "review" || step === "confirm" || step === "list-confirm") {
    try {
      await shareSettings(); // the limits on orders are set here
    } catch (e) {
      note(e);
      return nothing("Your limits couldn't be checked. Nothing was bought. Try again in a minute.");
    }
  }
  try {
    // A confirm carries the id and nothing else, so it can't change what is bought.
    return await post(`/api/desk/orders`, step === "review" ? { do: step, order } : { do: step, id }, 55_000);
  } catch (e) {
    note(e);
    if (step === "review") return nothing("Buying isn't answering. Nothing was bought. Try again in a minute.");
    if (e instanceof NotReady) return nothing("Buying isn't available right now. Nothing was changed.");
    return { done: true, ok: false, message: UNCLEAR };
  }
}
