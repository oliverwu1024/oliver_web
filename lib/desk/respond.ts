import "server-only";
import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";
import { pageFromRust } from "./rust-pages";

const headers = { "cache-control": "private, no-store", "x-robots-tag": "noindex" };
const notFound = () => new Response("Not Found", { status: 404 });

/** One of the desk's pages, answered by the Rust server. Owner only: everyone else gets the same bare 404 as a wrong address. */
export async function fromRust(req: Request): Promise<Response> {
  await connection();
  if (!(await isOwner())) return notFound();
  const { status, body } = await pageFromRust(req);
  return new Response(body, { status, headers: { ...headers, "content-type": "application/json" } });
}

/** Owner-only JSON for requests that change something, only accepted from this site's own pages. */
export async function respondToPost(req: Request, run: () => Promise<unknown>): Promise<Response> {
  const origin = req.headers.get("origin");
  if (!origin || origin !== new URL(req.url).origin) return notFound();
  await connection();
  if (!(await isOwner())) return notFound();
  try {
    const body = await run();
    if (body === null) return Response.json({ error: "That isn't a valid request" }, { status: 400, headers });
    return Response.json(body, { headers });
  } catch (e) {
    console.error("[desk]", e);
    return Response.json({ error: e instanceof Error ? e.message : "Could not do this" }, { status: 502, headers });
  }
}
