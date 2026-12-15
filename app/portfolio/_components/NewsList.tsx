import Link from "next/link";
import type { NewsItem } from "@/lib/news/rss";

function ago(t: number, now: number) {
  const m = Math.max(1, Math.round((now - t) / 60_000));
  return m < 60 ? `${m}m ago` : m < 48 * 60 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
}

export default function NewsList({ items, now, summaries = false }: { items: NewsItem[]; now: number; summaries?: boolean }) {
  return (
    <ul className="divide-y divide-foreground/5">
      {items.map((n) => (
        <li key={n.url} className="py-3">
          <a href={n.url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium hover:text-accent break-words">
            {n.title}
          </a>
          {summaries && n.summary && <p className="mt-1 text-sm text-muted line-clamp-2">{n.summary}</p>}
          <p className="mt-1 text-xs text-muted">
            {n.source} · {ago(n.time, now)}
            {n.assets.map((a) => (
              <span key={a} className="ml-2 px-1.5 rounded bg-accent/10 text-accent">{a}</span>
            ))}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** Headlines card for other pages. */
export function NewsCard({ title, items, now, href }: { title: string; items: NewsItem[]; now: number; href?: string }) {
  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider">{title}</h2>
        {href && <Link href={href} className="text-xs font-mono text-accent hover:underline">View →</Link>}
      </div>
      {items.length ? <NewsList items={items} now={now} /> : <p className="mt-3 text-sm text-muted">Nothing recent.</p>}
    </section>
  );
}
