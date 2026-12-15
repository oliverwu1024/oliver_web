import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { loadInsights } from "@/lib/analysis/load";
import { assetsOf, getNews } from "@/lib/news/load";
import { isOwner } from "@/lib/portfolio/access";
import NewsList from "../_components/NewsList";

export const metadata: Metadata = { title: "News · Portfolio" };

const TABS = [
  { id: "mine", label: "Your assets" },
  { id: "crypto", label: "Crypto" },
  { id: "markets", label: "Markets" },
] as const;

export default async function NewsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await connection();
  if (!(await isOwner())) notFound();
  const sp = await searchParams;
  const tab = TABS.find((t) => t.id === sp.tab)?.id ?? "mine";

  const now = new Date().getTime();
  const { radar } = await loadInsights();
  const news = await getNews(assetsOf(radar));
  const items = news.filter((n) => (tab === "mine" ? n.assets.length > 0 : n.topic === tab)).slice(0, 50);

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
        {tab === "mine" ? "Stories about what you hold, target or watch. " : ""}Last 3 days, refreshed every 15 minutes.
      </p>
      {items.length ? <NewsList items={items} now={now} summaries /> : <p className="mt-4 text-sm text-muted">Nothing recent.</p>}
    </section>
  );
}
