import { cookies } from "next/headers";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { finishSchwabSignIn } from "@/lib/desk/rust-stocks";
import { FROM_COOKIE, STATE_COOKIE, stateMatches } from "@/lib/schwab/state";

/** Where Schwab returns after login. Owner only, and only for a login this browser started. */
export async function GET(req: Request) {
  await connection();
  if (!(await isOwner())) return new Response("Not Found", { status: 404 });
  const q = new URL(req.url).searchParams;
  const jar = await cookies();
  const expected = jar.get(STATE_COOKIE)?.value;
  jar.delete(STATE_COOKIE);
  // Only ever one of these two pages, whatever the cookie says.
  const page = jar.get(FROM_COOKIE)?.value === "desk" ? "/desk?page=orders" : "/portfolio/stocks?";
  jar.delete(FROM_COOKIE);

  let ok = false;
  const code = q.get("code");
  if (code && stateMatches(expected, q.get("state"))) {
    ok = await finishSchwabSignIn(code).catch((e) => {
      console.error("[schwab]", e instanceof Error ? e.message : e);
      return false;
    });
  }
  return new Response(null, {
    status: 303,
    headers: { location: ok ? page.replace(/\?$/, "") : `${page}&connect=failed`.replace("?&", "?"), "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}
