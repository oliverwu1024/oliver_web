/** Our simple markdown → the small HTML subset Telegram accepts. Everything else is escaped. */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function toTelegramHtml(md: string): string {
  return md
    .split("\n")
    .map((raw) => {
      const h = raw.match(/^\s*#{1,6}\s+(.*)$/);
      const line = h ? `**${h[1].replace(/\*\*/g, "")}**` : raw.replace(/^(\s*)[-*]\s+/, "$1• ");
      return esc(line)
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
        .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
    })
    .join("\n");
}

/**
 * Split at line breaks so each part fits Telegram's 4096-character limit. Runs
 * before the HTML conversion, so a tag is never cut in half.
 */
export function splitMessage(text: string, max = 3500): string[] {
  const parts: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    for (let rest = line; ; rest = rest.slice(max)) {
      const piece = rest.slice(0, max);
      if (cur && cur.length + 1 + piece.length > max) {
        parts.push(cur);
        cur = piece;
      } else cur = cur ? `${cur}\n${piece}` : piece;
      if (rest.length <= max) break;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}
