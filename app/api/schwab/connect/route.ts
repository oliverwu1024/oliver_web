import { cookies } from "next/headers";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { schwabSignInUrl } from "@/lib/desk/rust-stocks";
import { schwabConfigured } from "@/lib/schwab/oauth";
import { FROM_COOKIE, newState, STATE_COOKIE } from "@/lib/schwab/state";

/** Sends the owner to Schwab's login page. 404 for everyone else. */
export async function GET(req: Request) {
  await connection();
  if (!(await isOwner()) || !schwabConfigured()) return new Response("Not Found", { status: 404 });
  const state = newState();
  const jar = await cookies();
  const options = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax", // sent on the way back from Schwab
    path: "/",
    maxAge: 600,
  } as const;
  jar.set(STATE_COOKIE, state, options);
  if (new URL(req.url).searchParams.get("from") === "desk") jar.set(FROM_COOKIE, "desk", options);
  else jar.delete(FROM_COOKIE);
  return new Response(null, { status: 302, headers: { location: await schwabSignInUrl(state), "cache-control": "no-store" } });
}
