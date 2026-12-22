import { cookies } from "next/headers";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { schwabSignInUrl } from "@/lib/desk/rust-stocks";
import { newState, STATE_COOKIE } from "@/lib/schwab/state";

/** Sends the owner to Schwab's login page. 404 for everyone else. */
export async function GET() {
  await connection();
  if (!(await isOwner())) return new Response("Not Found", { status: 404 });
  const state = newState();
  const url = await schwabSignInUrl(state).catch(() => null);
  if (!url) return new Response(null, { status: 302, headers: { location: "/desk?page=orders&connect=failed", "cache-control": "no-store" } });
  const jar = await cookies();
  jar.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax", // sent on the way back from Schwab
    path: "/",
    maxAge: 600,
  });
  return new Response(null, { status: 302, headers: { location: url, "cache-control": "no-store" } });
}
