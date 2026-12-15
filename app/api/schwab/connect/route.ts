import { cookies } from "next/headers";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { authorizeUrl, schwabConfigured } from "@/lib/schwab/oauth";
import { newState, STATE_COOKIE } from "@/lib/schwab/state";

/** Sends the owner to Schwab's login page. 404 for everyone else. */
export async function GET() {
  await connection();
  if (!(await isOwner()) || !schwabConfigured()) return new Response("Not Found", { status: 404 });
  const state = newState();
  (await cookies()).set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax", // sent on the way back from Schwab
    path: "/",
    maxAge: 600,
  });
  return new Response(null, { status: 302, headers: { location: authorizeUrl(state), "cache-control": "no-store" } });
}
