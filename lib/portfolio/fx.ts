import "server-only";
import { cookies } from "next/headers";
import { CURRENCIES } from "./cash-shared";

/** The display currency the owner chose. The Rust server reads the same cookie and converts. */
export const DISPLAY_COOKIE = "pf_ccy";

/** The display currency chosen in Settings (cookie), default USD. */
export async function readDisplayCurrency(): Promise<string> {
  const chosen = (await cookies()).get(DISPLAY_COOKIE)?.value?.toUpperCase();
  return chosen && (CURRENCIES as readonly string[]).includes(chosen) ? chosen : "USD";
}
