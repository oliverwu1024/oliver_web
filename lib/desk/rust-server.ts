import "server-only";

/** Where the Rust server is and what it wants to see. Throws if it isn't set up. It does all of the portfolio's work. */
export function rustServer(): { url: string; secret: string } {
  const url = process.env.DESK_SERVER_URL?.trim().replace(/\/+$/, "");
  const secret = process.env.DESK_SERVER_SECRET?.trim();
  if (!url || !secret) throw new Error("Set DESK_SERVER_URL and DESK_SERVER_SECRET first, then redeploy");
  const local = process.env.NODE_ENV === "development" && url.startsWith("http://localhost:");
  if (!local && !/^https:\/\/[a-z0-9.-]+$/i.test(url)) throw new Error("DESK_SERVER_URL must be https:// and the host name, nothing else");
  return { url, secret };
}
