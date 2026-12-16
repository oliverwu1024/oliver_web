import "server-only";

/**
 * What the Rust server does instead of this site. RUST_JOBS is a list like
 * "bot,alerts,briefs", and empty means nothing.
 */
export type Part = "bot" | "alerts" | "briefs" | "telegram" | "changes" | "snapshot" | "backup" | "pages" | "login" | "stocks" | "buying";
export const inRust = (part: Part) => (process.env.RUST_JOBS ?? "").split(",").some((p) => p.trim() === part);

/** Where the Rust server is and what it wants to see. Throws if it isn't set up. */
export function rustServer(): { url: string; secret: string } {
  const url = process.env.DESK_SERVER_URL?.trim().replace(/\/+$/, "");
  const secret = process.env.DESK_SERVER_SECRET?.trim();
  if (!url || !secret) throw new Error("Set DESK_SERVER_URL and DESK_SERVER_SECRET first, then redeploy");
  const local = process.env.NODE_ENV === "development" && url.startsWith("http://localhost:");
  if (!local && !/^https:\/\/[a-z0-9.-]+$/i.test(url)) throw new Error("DESK_SERVER_URL must be https:// and the host name, nothing else");
  return { url, secret };
}
