import { rustServer } from "@/lib/desk/rust-server";

/**
 * Public: real daily prices and headlines for the demo's fixed list of names, from the
 * Rust server. It takes no input, and the server builds it from that list alone, never
 * from the real portfolio. Vercel keeps a copy for an hour, so visitors can't make the
 * server or the price sources do more work.
 */
export async function GET() {
  try {
    const { url, secret } = rustServer();
    const res = await fetch(`${url}/api/demo/market`, {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(25_000), headers: { authorization: `Bearer ${secret}` },
    });
    if (!res.ok) throw new Error(`the server said ${res.status}`);
    return new Response(await res.arrayBuffer(), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=600, s-maxage=3600, stale-while-revalidate=86400" },
    });
  } catch (e) {
    console.warn("[demo market]", e);
    // The demo then shows its own made-up prices. Not kept, so the next visitor tries again.
    return Response.json({ error: "No market data right now" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
