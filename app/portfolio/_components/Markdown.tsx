import { Fragment, type ReactNode } from "react";

/**
 * Minimal markdown for AI-written text: headings, bullets, numbered lists,
 * bold, italics, inline code and http(s) links. It only ever builds React elements, so
 * model or web content can't inject HTML or script.
 */
const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(?<![\w*])\*([^*\s](?:[^*]*[^*\s])?)\*(?![\w*])/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] != null) out.push(<strong key={m.index}>{inline(m[1])}</strong>);
    else if (m[2] != null) out.push(<code key={m.index} className="font-mono text-[0.9em]">{m[2]}</code>);
    else if (m[5] != null) out.push(<em key={m.index}>{inline(m[5])}</em>);
    else
      out.push(
        <a key={m.index} href={m[4]} target="_blank" rel="noopener noreferrer nofollow" className="text-accent hover:underline">
          {m[3]}
        </a>,
      );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { kind: "h" | "p" | "ul" | "ol"; lines: string[]; nested: boolean[] };

function parse(md: string): Block[] {
  const blocks: Block[] = [];
  let open = null as Block | null;
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (!line) {
      open = null;
      continue;
    }
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) {
      blocks.push({ kind: "h", lines: [h[1]], nested: [false] });
      open = null;
      continue;
    }
    const li = line.match(/^(?:[-*•]|(\d+)[.)])\s+(.*)$/);
    // Indented items stay in the open list and are drawn one level in.
    const nested: boolean = !!li && /^(\s{2,}|\t)/.test(raw) && (open?.kind === "ul" || open?.kind === "ol");
    const kind: Block["kind"] = nested ? open!.kind : li ? (li[1] ? "ol" : "ul") : "p";
    if (!open || open.kind !== kind) blocks.push((open = { kind, lines: [], nested: [] }));
    open.nested.push(nested);
    open.lines.push(li ? li[2] : line);
  }
  return blocks;
}

export default function Markdown({ text }: { text: string }) {
  return (
    <div className="space-y-3 text-sm leading-relaxed break-words">
      {parse(text).map((b, i) => {
        if (b.kind === "h") return <h3 key={i} className="text-base font-semibold pt-2">{inline(b.lines[0])}</h3>;
        if (b.kind === "p")
          return (
            <p key={i}>
              {b.lines.map((l, j) => (
                <Fragment key={j}>{j > 0 && " "}{inline(l)}</Fragment>
              ))}
            </p>
          );
        const List = b.kind;
        return (
          <List key={i} className={`${b.kind === "ul" ? "list-disc" : "list-decimal"} pl-5 space-y-1.5`}>
            {b.lines.map((l, j) => <li key={j} className={b.nested[j] ? "ml-5 list-[circle]" : undefined}>{inline(l)}</li>)}
          </List>
        );
      })}
    </div>
  );
}
