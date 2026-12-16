import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { loadInsights } from "@/lib/analysis/load";
import { assetsOf, getNews } from "@/lib/news/load";
import { fairShare } from "@/lib/news/rss";
import { isOwner } from "@/lib/portfolio/access";
import NewsList from "../_components/NewsList";

export const metadata: Metadata = { title: "News · Portfolio" };

const TABS = [
  { id: "mine", label: "Your assets" },
  { id: "crypto", label: "Crypto" },
  { id: "markets", label: "Markets" },
] as const;

export default async function NewsPage({ searchParams }: { searchParams: Promise<{ tab?: string; asset?: string }> }) {
  await connection();
  if (!(await isOwner())) notFound();
  const sp = await searchParams;
  const tab = TABS.find((t) => t.id === sp.tab)?.id ?? "mine";

  const now = new Date().getTime();
  const { radar } = await loadInsights();
  const news = await getNews(assetsOf({ radar, stables: [] }));
  const mine = news.filter((n) => n.assets.length > 0);
  const count = (a: string) => mine.filter((n) => n.assets.includes(a)).length;
  const assets = [...new Map(radar.map((r) => [r.key, r])).values()]
    .map((r) => ({ key: r.key, market: r.market, count: count(r.key) }))
    .filter((a) => a.count > 0)
    .sort((a, b) => a.market.localeCompare(b.market) * -1 || a.key.localeCompare(b.key)); // stocks, then coins
  const only = tab === "mine" ? assets.find((a) => a.key === sp.asset)?.key : undefined;
  const items = only
    ? mine.filter((n) => n.assets.includes(only)).slice(0, 50)
    : tab === "mine"
      ? fairShare(mine, 60) // in turns: the first stories each cover a different asset
      : news.filter((n) => n.topic === tab).slice(0, 60);

  return (
    <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
      <nav aria-label="News topic" className="flex gap-1 p-1 rounded-xl bg-surface-2/60 w-fit">
        {TABS.map((t) => (
          <Link
            key={t.id}
            href={t.id === "mine" ? "/portfolio/news" : `/portfolio/news?tab=${t.id}`}
            aria-current={t.id === tab ? "page" : undefined}
            className={`px-4 py-1.5 text-sm rounded-lg transition-colors ${t.id === tab ? "bg-accent text-white" : "text-muted hover:text-foreground"}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <p className="mt-4 text-xs text-muted">
        {tab === "mine" ? "Stories about what you hold, target or watch, shared fairly between them. " : ""}Last 3 days, refreshed every 15 minutes.
      </p>
      {tab === "mine" && assets.length > 1 && (
        <nav aria-label="Filter by asset" className="mt-4 flex flex-wrap gap-2">
          {[{ key: undefined, count: 0 }, ...assets].map((a) => (
            <Link
              key={a.key ?? "all"}
              href={a.key ? `/portfolio/news?asset=${encodeURIComponent(a.key)}` : "/portfolio/news"}
              scroll={false}
              aria-current={a.key === only ? "page" : undefined}
              className={`px-3 py-1 text-xs rounded-full border transition-colors ${
                a.key === only ? "border-accent bg-accent/15 text-accent" : "border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30"
              }`}
            >
              {a.key ?? "All"}{a.key && <span className="ml-1 opacity-60">{a.count}</span>}
            </Link>
          ))}
        </nav>
      )}
      {items.length ? <NewsList items={items} now={now} summaries /> : <p className="mt-4 text-sm text-muted">Nothing recent.</p>}
    </section>
  );
}
