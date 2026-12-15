import "server-only";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";

const headers = { "cache-control": "private, no-store", "x-robots-tag": "noindex" };
const notFound = () => new Response("Not Found", { status: 404 });

/** Owner-only JSON. Everyone else gets the same bare 404 as a wrong address. */
export async function respond(load: () => Promise<unknown>): Promise<Response> {
  await connection();
  if (!(await isOwner())) return notFound();
  try {
    const body = await load();
    if (body instanceof Response) return body;
    if (body === null) return Response.json({ error: "That isn't a valid request" }, { status: 400, headers });
    return Response.json(body, { headers });
  } catch (e) {
    console.error("[desk]", e);
    return Response.json({ error: e instanceof Error ? e.message : "Could not load this" }, { status: 502, headers });
  }
}

/** For requests that change something: only accepted from this site's own pages. */
export async function respondToPost(req: Request, run: () => Promise<unknown>): Promise<Response> {
  const origin = req.headers.get("origin");
  if (!origin || origin !== new URL(req.url).origin) return notFound();
  return respond(run);
}
