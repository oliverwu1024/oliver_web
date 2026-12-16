import "server-only";

/**
 * What the Rust server does instead of this site. RUST_JOBS is a list like
 * "bot,alerts,briefs", and empty means nothing. "only" means all of it.
 */
export type Part = "bot" | "alerts" | "briefs" | "telegram" | "changes" | "snapshot" | "backup" | "pages" | "login" | "stocks" | "buying";
const listed = (word: string) => (process.env.RUST_JOBS ?? "").split(",").some((p) => p.trim() === word);
export const inRust = (part: Part) => rustOnly() || listed(part);

/**
 * With "only" in RUST_JOBS, Rust does everything and this site never steps in,
 * as if its own version were already deleted. A problem then shows, instead of
 * being covered up. Taking the word out brings the safety net back.
 */
export const rustOnly = () => listed("only");

/** Where the Rust server is and what it wants to see. Throws if it isn't set up. */
export function rustServer(): { url: string; secret: string } {
  const url = process.env.DESK_SERVER_URL?.trim().replace(/\/+$/, "");
  const secret = process.env.DESK_SERVER_SECRET?.trim();
  if (!url || !secret) throw new Error("Set DESK_SERVER_URL and DESK_SERVER_SECRET first, then redeploy");
  const local = process.env.NODE_ENV === "development" && url.startsWith("http://localhost:");
  if (!local && !/^https:\/\/[a-z0-9.-]+$/i.test(url)) throw new Error("DESK_SERVER_URL must be https:// and the host name, nothing else");
  return { url, secret };
}
