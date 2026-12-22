import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE, sessionIsOwners } from "@/lib/desk/session";

/**
 * Data-access gate. Call this before reading or rendering any portfolio data.
 *
 * Dev-only escape hatch: PORTFOLIO_DEV_BYPASS=1 lets you preview the dashboard
 * locally without signing in. It is ignored whenever NODE_ENV is
 * "production" (always the case on Vercel and in `next build`/`next start`).
 */
export async function isOwner(): Promise<boolean> {
  if (
    process.env.NODE_ENV === "development" &&
    process.env.PORTFOLIO_DEV_BYPASS === "1"
  ) {
    return true;
  }
  if (!process.env.ALLOWED_GITHUB_ID) return false;
  return sessionIsOwners((await cookies()).get(SESSION_COOKIE)?.value);
}
