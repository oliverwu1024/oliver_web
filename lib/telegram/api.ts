import "server-only";

export const SITE_URL = "https://oliverwu1024.dev";

/** The one Telegram account the bot talks to. In a private chat, chat id = user id. */
export function ownerTelegramId(): string | null {
  const id = process.env.ALLOWED_TELEGRAM_USER_ID?.trim();
  return id && /^\d+$/.test(id) ? id : null;
}

interface Update {
  message?: { text?: unknown; from?: { id?: unknown; is_bot?: unknown }; chat?: { id?: unknown; type?: unknown } };
}

/** The text of a private message from the owner; null for everyone and everything else. The Rust server answers it. */
export function ownerText(update: unknown): string | null {
  const owner = ownerTelegramId();
  const m = (update as Update | null)?.message;
  if (!owner || !m || m.from?.is_bot) return null;
  if (String(m.from?.id) !== owner || String(m.chat?.id) !== owner || m.chat?.type !== "private") return null;
  return typeof m.text === "string" && m.text.trim() ? m.text.trim() : null;
}
