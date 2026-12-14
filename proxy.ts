import { NextResponse } from "next/server";
import { auth } from "@/auth";

/**
 * Optimistic gate for the private portfolio. Anyone without a valid session
 * gets the site's normal 404 page, so the route looks like it doesn't exist.
 * The page re-checks the owner id itself (lib/portfolio/access.ts) — this is
 * not the only line of defence.
 */
const devBypass =
  process.env.NODE_ENV === "development" &&
  process.env.PORTFOLIO_DEV_BYPASS === "1";

export const proxy = auth((req) => {
  if (devBypass || req.auth?.user?.githubId) return NextResponse.next();
  return NextResponse.rewrite(new URL("/__not-found", req.url), {
    status: 404,
  });
});

export const config = {
  matcher: ["/portfolio", "/portfolio/:path*"],
};
