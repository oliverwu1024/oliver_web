import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { SITE_URL } from "@/lib/telegram/api";
import { rustServer } from "./rust-server";
import { shareSettings } from "./server-settings";

/**
 * Sign-in by the Rust server. Rust talks to GitHub and keeps the list of
 * sessions. This side sets the cookies and looks visitors up in that list, so
 * staying signed in doesn't depend on Rust running.
 */
const secure = process.env.NODE_ENV === "production";
/** Browsers only accept a __Host- cookie from this exact site, over https. */
const prefix = secure ? "__Host-" : "";
export const SESSION_COOKIE = `${prefix}desk`;
const STARTED_COOKIE = `${prefix}desk-login`;
const cookie = { httpOnly: true, secure, sameSite: "lax", path: "/" } as const;
const DOC = "sessions";

interface Session {
  id: string;
  github: string;
  until: number;
}

const fingerprint = (session: string) => createHash("sha256").update(session).digest("hex");

/** Is this cookie one of the owner's current sessions? */
export async function sessionIsOwners(session: string | undefined): Promise<boolean> {
  const owner = process.env.ALLOWED_GITHUB_ID;
  if (!owner || !session || !/^[A-Za-z0-9_-]{43}$/.test(session)) return false;
  try {
    const all = (await readEncrypted<Session[]>(DOC)) ?? [];
    const id = fingerprint(session);
    return all.some((s) => s.id === id && s.github === owner && s.until > Date.now());
  } catch (e) {
    console.error("[login]", e instanceof Error ? e.message : e);
    return false;
  }
}

async function rust<T>(step: "start" | "finish" | "end", body: unknown = {}): Promise<T> {
  const { url, secret } = rustServer();
  const res = await fetch(`${url}/api/login/${step}`, {
    method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(body),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(step === "finish" ? 25_000 : 6_000),
  });
  if (!res.ok) throw new Error(`Rust ${step} responded ${res.status}`);
  return (await res.json()) as T;
}

const to = (address: string, req: NextRequest) => {
  const res = NextResponse.redirect(new URL(address, req.url));
  res.headers.set("cache-control", "private, no-store");
  return res;
};

const notWorking = (e: unknown) => {
  console.error("[login]", e instanceof Error ? e.message : e);
  return new NextResponse("Signing in isn't working right now. Try again in a minute.", { status: 503, headers: { "cache-control": "no-store" } });
};

/** Answers /api/auth/signin and GitHub's way back. Null for anything else. */
export async function signInWithRust(req: NextRequest): Promise<NextResponse | null> {
  const { origin, pathname, searchParams: q } = req.nextUrl;
  // GitHub only sends people back to the real address, so a preview can't finish what it starts.
  if (secure && origin !== SITE_URL) return null;

  if (pathname === "/api/auth/signin") {
    try {
      await shareSettings().catch((e) => console.warn("[settings]", e)); // Rust has to know who the owner is
      const { url, started } = await rust<{ url: string; started: string }>("start");
      const res = to(url, req);
      res.cookies.set(STARTED_COOKIE, started, { ...cookie, maxAge: 600 });
      return res;
    } catch (e) {
      return notWorking(e);
    }
  }

  const started = req.cookies.get(STARTED_COOKIE)?.value;
  if (pathname !== "/api/auth/callback/github" || !started) return null;
  const finish = async () => {
    const [code, state] = [q.get("code"), q.get("state")];
    if (!code || !state) return to("/", req); // they changed their mind on GitHub's page
    try {
      const done = await rust<{ session?: string; seconds?: number }>("finish", { code, state, started });
      if (!done.session) return to("/", req); // not the owner: say nothing
      const res = to("/desk", req);
      res.cookies.set(SESSION_COOKIE, done.session, { ...cookie, maxAge: done.seconds });
      return res;
    } catch (e) {
      return notWorking(e);
    }
  };
  const res = await finish();
  res.cookies.set(STARTED_COOKIE, "", { ...cookie, maxAge: 0 });
  return res;
}

/** Ends the session itself, not just the cookie, so a copy of the cookie is worthless too. */
export async function endSession(): Promise<void> {
  const jar = await cookies();
  const session = jar.get(SESSION_COOKIE)?.value;
  if (!session) return;
  jar.set(SESSION_COOKIE, "", { ...cookie, maxAge: 0 });
  try {
    await rust("end", { session });
  } catch (e) {
    console.error("[login] the site ends it instead:", e instanceof Error ? e.message : e);
    const all = (await readEncrypted<Session[]>(DOC).catch(() => null)) ?? [];
    await writeEncrypted(DOC, all.filter((s) => s.id !== fingerprint(session))).catch(() => {});
  }
}
