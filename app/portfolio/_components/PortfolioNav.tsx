"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/portfolio", label: "Overview" },
  { href: "/portfolio/crypto", label: "Crypto" },
  { href: "/portfolio/stocks", label: "Stocks" },
  { href: "/portfolio/cash", label: "Cash" },
  { href: "/portfolio/markets", label: "Markets" },
  { href: "/portfolio/insights", label: "Insights" },
  { href: "/portfolio/news", label: "News" },
  { href: "/portfolio/journal", label: "Journal" },
  { href: "/portfolio/briefs", label: "Briefs" },
  { href: "/portfolio/alerts", label: "Alerts" },
];

export default function PortfolioNav() {
  const path = usePathname();
  return (
    <nav aria-label="Portfolio sections" className="flex gap-1 p-1 rounded-xl bg-surface border border-foreground/5 w-fit max-w-full overflow-x-auto">
      {TABS.map((t) => {
        const active = path === t.href || (t.href !== "/portfolio" && path.startsWith(`${t.href}/`));
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={`shrink-0 px-4 py-1.5 text-sm rounded-lg transition-colors ${
              active ? "bg-accent text-white" : "text-muted hover:text-foreground"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
