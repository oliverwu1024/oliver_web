import { inDemo } from "./demo/mode";

/**
 * The only place the desk talks to anything. The public demo (/demo) gets its
 * answers from sample data in the browser and never sends a request, so there
 * is no way for it to reach the real portfolio.
 */

export class SignedOut extends Error {}

export interface Answer {
  ok: boolean;
  message?: string;
}

async function readJson(res: Response): Promise<unknown> {
  if (res.status === 404) throw new SignedOut("Your sign-in has run out");
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok || body === null) throw new Error(body?.error ?? "The server didn't answer");
  return body;
}

/** The answer to /api/desk/<key>. */
export async function read(key: string): Promise<unknown> {
  if (inDemo()) return (await import("./demo/answers")).answer(key);
  return readJson(await fetch(`/api/desk/${key}`));
}

/** Send a change. A path that starts with / is used as it is. */
export async function change(path: string, body: unknown): Promise<unknown> {
  if (inDemo()) return (await import("./demo/answers")).pretend(path, body);
  return readJson(await fetch(path.startsWith("/") ? path : `/api/desk/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
}
