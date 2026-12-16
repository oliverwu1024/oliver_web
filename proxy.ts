import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/auth";
import { THEME_SCRIPT } from "@/app/theme-script";
import { SESSION_COOKIE, sessionIsOwners } from "@/lib/desk/session";
import { rustOnly } from "@/lib/desk/rust-server";
import { newAddress, OLD_SITE_COOKIE } from "@/lib/desk/moved";

/**
 * Gate + Content-Security-Policy for the private portfolio.
 *
 * - Anyone without a valid session gets the site's normal 404 page, so the
 *   route looks like it doesn't exist. Pages and server actions re-check the
 *   owner themselves (lib/portfolio/access.ts) — this is not the only defence.
 * - The owner gets a strict, per-request nonce-based CSP (Next applies the
 *   nonce to its own scripts). The root layout's inline theme script is
 *   allowed by its exact SHA-256 hash.
 * - The owner's visits to the old /portfolio pages go to the new ones in /desk,
 *   unless they chose the old site (/portfolio?old=1, for a day).
 */
const devBypass =
  process.env.NODE_ENV === "development" &&
  process.env.PORTFOLIO_DEV_BYPASS === "1";
const isDev = process.env.NODE_ENV === "development";

const THEME_HASH = `'sha256-${createHash("sha256").update(THEME_SCRIPT).digest("base64")}'`;

function contentSecurityPolicy(nonce: string) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${THEME_HASH}${isDev ? " 'unsafe-eval'" : ""}`,
    // Inline style attributes (charts, bar widths) need 'unsafe-inline'; styles can't run code.
    "style-src 'self' 'unsafe-inline'",
    // Token icons are proxied through /api/portfolio/icon — no third-party images.
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

/** Where an old address should go now, or null to serve what was asked for. */
function moved(req: NextRequest): NextResponse | null {
  const { pathname, searchParams } = req.nextUrl;
  if (pathname !== "/portfolio" && !pathname.startsWith("/portfolio/")) return null;
  const view = req.method === "GET" || req.method === "HEAD";
  if (rustOnly()) return view ? NextResponse.redirect(new URL(newAddress(pathname, searchParams), req.url)) : new NextResponse("Not Found", { status: 404 });
  if (!view) return null; // the old pages' own forms
  const cookie = { path: "/portfolio", httpOnly: true, sameSite: "lax", secure: !isDev } as const;
  if (searchParams.get("old") === "1") {
    const res = NextResponse.redirect(new URL("/portfolio", req.url));
    res.cookies.set(OLD_SITE_COOKIE, "1", { ...cookie, maxAge: 86_400 });
    return res;
  }
  const leaving = searchParams.get("old") === "0";
  if (!leaving && req.cookies.get(OLD_SITE_COOKIE)?.value === "1") return null;
  const res = NextResponse.redirect(new URL(newAddress(pathname, searchParams), req.url));
  if (leaving) res.cookies.set(OLD_SITE_COOKIE, "", { ...cookie, maxAge: 0 });
  return res;
}

export const proxy = auth(async (req) => {
  if (devBypass || (!rustOnly() && req.auth?.user?.githubId) || (await sessionIsOwners(req.cookies.get(SESSION_COOKIE)?.value))) {
    const elsewhere = moved(req);
    if (elsewhere) return elsewhere;
    const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
    const policy = contentSecurityPolicy(nonce);
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("Content-Security-Policy", policy);
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set("Content-Security-Policy", policy);
    return res;
  }
  // Server Action POSTs get a bare 404. Rewriting them to the not-found page
  // makes Next forward the action back to its owning page (through this proxy
  // again), which never resolves.
  if (req.headers.has("next-action")) {
    return new NextResponse("Not Found", { status: 404 });
  }
  return NextResponse.rewrite(new URL("/__not-found", req.url), {
    status: 404,
  });
});

export const config = {
  matcher: ["/portfolio", "/portfolio/:path*", "/desk", "/desk/:path*"],
};
