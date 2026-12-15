import "server-only";
import { splitMessage, toTelegramHtml } from "./format";

export const SITE_URL = "https://oliverwu1024.dev";

/** The one Telegram account the bot talks to. In a private chat, chat id = user id. */
export function ownerTelegramId(): string | null {
  const id = process.env.ALLOWED_TELEGRAM_USER_ID?.trim();
  return id && /^\d+$/.test(id) ? id : null;
}

export function telegramConfigured(): boolean {
  return !!process.env.TELEGRAM_BOT_TOKEN?.trim() && !!ownerTelegramId();
}

class TelegramError extends Error {
  constructor(
    public code: number,
    description: string,
  ) {
    super(`Telegram ${code}: ${description}`);
  }
}

async function call(method: string, body: object): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // The URL contains the token, so never pass the original error on.
    throw new Error(`Telegram ${method}: network error`);
  }
  if (!res.ok) {
    const d = (await res.json().catch(() => null)) as { description?: string } | null;
    throw new TelegramError(res.status, d?.description ?? "request failed");
  }
}

export interface SendOptions {
  silent?: boolean;
  /** Adds a button that opens this page of the site. */
  link?: { text: string; path: string };
}

/** Send simple markdown to the owner, and only ever to the owner. */
export async function sendToOwner(markdown: string, opts: SendOptions = {}): Promise<void> {
  const chat_id = ownerTelegramId();
  if (!chat_id) throw new Error("ALLOWED_TELEGRAM_USER_ID is not set");
  const parts = splitMessage(markdown);
  for (let i = 0; i < parts.length; i++) {
    const base = {
      chat_id,
      disable_notification: opts.silent ?? false,
      link_preview_options: { is_disabled: true },
      ...(opts.link && i === parts.length - 1
        ? { reply_markup: { inline_keyboard: [[{ text: opts.link.text, url: `${SITE_URL}${opts.link.path}` }]] } }
        : {}),
    };
    try {
      await call("sendMessage", { ...base, text: toTelegramHtml(parts[i]), parse_mode: "HTML" });
    } catch (e) {
      if (!(e instanceof TelegramError) || e.code !== 400) throw e;
      await call("sendMessage", { ...base, text: parts[i] }); // formatting rejected: send it plain
    }
  }
}

/** Send a file to the owner. */
export async function sendFileToOwner(name: string, content: string, caption: string): Promise<void> {
  const chat = ownerTelegramId();
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!chat || !token) throw new Error("Telegram isn't set up");
  const form = new FormData();
  form.set("chat_id", chat);
  form.set("caption", caption);
  form.set("disable_notification", "true");
  form.set("document", new Blob([content], { type: "application/json" }), name);
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: "POST", body: form, cache: "no-store", signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new Error("Telegram sendDocument: network error"); // the original error could contain the token
  }
  if (!res.ok) throw new Error(`Telegram sendDocument responded ${res.status}`);
}

/** Show "typing…" until `work` finishes (Telegram clears it after 5 seconds). */
export async function whileTyping<T>(work: () => Promise<T>): Promise<T> {
  const ping = () => void call("sendChatAction", { chat_id: ownerTelegramId(), action: "typing" }).catch(() => {});
  ping();
  const timer = setInterval(ping, 4500);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

export async function setCommands(commands: { command: string; description: string }[]): Promise<void> {
  await call("setMyCommands", { commands });
}
