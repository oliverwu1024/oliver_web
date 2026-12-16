import "server-only";
import { cookies } from "next/headers";
import { auth } from "@/auth";
import { rustOnly } from "@/lib/desk/rust-server";
import { SESSION_COOKIE, sessionIsOwners } from "@/lib/desk/session";

/**
 * Data-access gate. Call this before reading or rendering any portfolio data.
 *
 * Dev-only escape hatch: PORTFOLIO_DEV_BYPASS=1 lets you preview the dashboard
 * locally before GitHub OAuth is set up. It is ignored whenever NODE_ENV is
 * "production" (always the case on Vercel and in `next build`/`next start`).
 */
export async function isOwner(): Promise<boolean> {
  if (
    process.env.NODE_ENV === "development" &&
    process.env.PORTFOLIO_DEV_BYPASS === "1"
  ) {
    return true;
  }
  const allowed = process.env.ALLOWED_GITHUB_ID;
  if (!allowed) return false;
  if (await sessionIsOwners((await cookies()).get(SESSION_COOKIE)?.value)) return true;
  if (rustOnly()) return false; // only Rust's sign-in counts
  const session = await auth();
  return session?.user?.githubId === allowed;
}
