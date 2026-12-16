"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/**
 * Data and addresses for the desk. Answers are kept in memory, so going back
 * to a page shows it at once and refreshes it quietly. Nothing private is
 * written to the browser's storage.
 */

interface Entry {
  data?: unknown;
  error?: string;
  at: number;
  loading: boolean;
  /** Goes up when the data is thrown away, so a late answer to an old request is ignored. */
  turn: number;
}

export class SignedOut extends Error {}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
/** How many parts of the page are showing each key. These are never dropped. */
const inUse = new Map<string, number>();
const EMPTY: Entry = { at: 0, loading: false, turn: 0 };
const FRESH_MS = 30_000;
const KEEP = 60;

function set(key: string, next: Entry) {
  entries.delete(key); // re-adding moves it to the end, so the oldest are dropped first
  entries.set(key, next);
  for (const old of entries.keys()) {
    if (entries.size <= KEEP) break;
    if (old !== key && !inUse.get(old)) entries.delete(old);
  }
  listeners.forEach((l) => l());
}

async function readJson(res: Response): Promise<unknown> {
  if (res.status === 404) throw new SignedOut("Your sign-in has run out");
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok || body === null) throw new Error(body?.error ?? "The server didn't answer");
  return body;
}

async function load(key: string) {
  const was = entries.get(key) ?? EMPTY;
  if (was.loading) return;
  set(key, { ...was, loading: true });
  const finish = (next: Partial<Entry>) => {
    const now = entries.get(key) ?? was;
    if (now.turn === was.turn) set(key, { ...now, ...next, loading: false, at: Date.now() });
  };
  try {
    finish({ data: await readJson(await fetch(`/api/desk/${key}`)), error: undefined });
  } catch (e) {
    finish({ error: e instanceof SignedOut ? "signed-out" : e instanceof Error ? e.message : "Could not load this" });
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export interface Loaded<T> {
  data?: T;
  error?: string;
  loading: boolean;
  reload: () => void;
}

/** Data from /api/desk/<key>. Null key: nothing to load yet. `every` refreshes it while the page is visible. */
export function useData<T>(key: string | null, every?: number): Loaded<T> {
  const entry = useSyncExternalStore(subscribe, () => (key ? (entries.get(key) ?? EMPTY) : EMPTY), () => EMPTY);
  const { turn } = entry;
  useEffect(() => {
    if (!key) return;
    inUse.set(key, (inUse.get(key) ?? 0) + 1);
    return () => {
      const left = (inUse.get(key) ?? 1) - 1;
      if (left > 0) inUse.set(key, left);
      else inUse.delete(key);
    };
  }, [key]);
  useEffect(() => {
    if (!key) return;
    const stale = () => Date.now() - (entries.get(key)?.at ?? 0) > FRESH_MS;
    if (stale()) void load(key);
    const back = () => document.visibilityState === "visible" && stale() && void load(key);
    document.addEventListener("visibilitychange", back);
    const timer = every ? setInterval(() => document.visibilityState === "visible" && void load(key), every) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", back);
      clearInterval(timer);
    };
  }, [key, every, turn]);
  const reload = useCallback(() => void (key && load(key)), [key]);
  return { data: entry.data as T | undefined, error: entry.error, loading: entry.loading, reload };
}

/** Like useData, but when the key changes the old view stays up until the new one is ready. */
export function useSteady<T>(key: string): Loaded<T> {
  const [seen, setSeen] = useState(key);
  const now = useData<T>(key);
  const before = useData<T>(seen === key ? null : seen);
  if (seen !== key && now.data !== undefined) setSeen(key);
  return { ...now, data: now.data ?? before.data };
}

/** Reload everything that starts with one of these, keeping what's on screen until the new data arrives. */
export function refresh(...prefixes: string[]) {
  for (const [key, e] of [...entries]) {
    if (!prefixes.length || prefixes.some((p) => key.startsWith(p))) entries.set(key, { ...e, at: 0, loading: false, turn: e.turn + 1 });
  }
  listeners.forEach((l) => l());
}

export interface Answer {
  ok: boolean;
  message?: string;
}

/** Send a change. Problems come back as a message, never as a thrown error. */
export async function send<T extends Answer = Answer>(path: string, body: unknown = {}): Promise<T | Answer> {
  try {
    const res = await fetch(path.startsWith("/") ? path : `/api/desk/${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return (await readJson(res)) as T;
  } catch (e) {
    return { ok: false, message: e instanceof SignedOut ? "Your sign-in has run out. Reload the page to sign in." : e instanceof Error ? e.message : "That didn't work" };
  }
}

// ---- addresses: /desk?page=crypto&a=crypto:BTC

const MOVED = "desk:moved";
const onMove = (l: () => void) => {
  window.addEventListener("popstate", l);
  window.addEventListener(MOVED, l);
  return () => {
    window.removeEventListener("popstate", l);
    window.removeEventListener(MOVED, l);
  };
};

export const useQuery = (): URLSearchParams =>
  new URLSearchParams(useSyncExternalStore(onMove, () => window.location.search, () => ""));

export const href = (q: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString();
  return s ? `/desk?${s}` : "/desk";
};

/** "crypto:BTC" names any asset, owned or not. */
export function parseAsset(id: string | null | undefined) {
  const m = id?.match(/^(crypto|stock):([A-Z0-9.\-]{1,15})$/i);
  return m ? { market: m[1].toLowerCase() as "crypto" | "stock", symbol: m[2].toUpperCase() } : null;
}

/** Every asset has one home: stocks open in Buy, coins in Crypto. */
export function assetHref(id: string): string {
  const a = parseAsset(id);
  if (!a) return "/desk";
  return href(a.market === "stock" ? { page: "buy", symbol: a.symbol } : { page: "crypto", a: `crypto:${a.symbol}` });
}

/** `replace` for small changes, like a chart range, that shouldn't fill up the Back button. */
export function go(to: string, replace = false) {
  if (replace) window.history.replaceState(null, "", to);
  else window.history.pushState(null, "", to);
  window.dispatchEvent(new Event(MOVED));
  if (!replace) window.scrollTo({ top: 0, behavior: "instant" });
}
