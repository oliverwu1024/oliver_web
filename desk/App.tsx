"use client";

import { useState } from "react";
import { CURRENCIES } from "@/lib/portfolio/cash-shared";
import Briefs from "./pages/Briefs";
import Buy from "./pages/Buy";
import Desk from "./pages/Desk";
import Orders from "./pages/Orders";
import Radar from "./pages/Radar";
import { href, refresh, send, useQuery } from "./store";
import { Go } from "./ui";

/** Pages not rebuilt yet open on the current site. */
const PAGES: { name: string; page?: string; old?: string }[] = [
  { name: "Desk" },
  { name: "Buy", page: "buy" },
  { name: "Orders", page: "orders" },
  { name: "Radar", page: "radar" },
  { name: "Briefs", page: "briefs" },
  { name: "News", old: "/portfolio/news" },
  { name: "Journal", old: "/portfolio/journal" },
  { name: "Bot", old: "/portfolio/bot" },
  { name: "Alerts", old: "/portfolio/alerts" },
  { name: "Cash", old: "/portfolio/cash" },
];

function setCurrency(v: string) {
  const secure = location.protocol === "https:" ? "; secure" : "";
  for (const path of ["/desk", "/api/desk", "/portfolio"]) {
    document.cookie = `pf_ccy=${v}; path=${path}; max-age=31536000; samesite=lax${secure}`;
  }
}

function Settings({ currency, signOut }: { currency: string; signOut: () => Promise<void> }) {
  const [ccy, setCcy] = useState(currency);
  const [note, setNote] = useState("");
  return (
      <div className="dk-settings">
        <label>
          Show amounts in
          <select value={ccy} onChange={(e) => { setCcy(e.target.value); setCurrency(e.target.value); refresh(); }}>
            {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <button type="button" className="dk-option" onClick={async () => {
          setNote("Refreshing…");
          const r = await send("/api/portfolio/refresh");
          setNote(r.message ?? "");
          if (r.ok) refresh();
        }}>Refresh prices</button>
        <button type="button" className="dk-option" onClick={async () => {
          setNote("Saving…");
          const r = await send("snapshot");
          setNote(r.message ?? "");
          if (r.ok) refresh("overview");
        }}>Save today&apos;s net worth</button>
        <button type="button" className="dk-option" onClick={() => {
          const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
          document.documentElement.setAttribute("data-theme", next);
          localStorage.setItem("theme", next);
        }}>Light or dark</button>
        <a className="dk-option" href="/portfolio">Current site</a>
        <button type="button" className="dk-option" onClick={() => void signOut()}>Sign out</button>
        <p role="status" className="dk-soft">{note}</p>
      </div>
  );
}

function Page({ name }: { name?: string }) {
  switch (name) {
    case "buy": return <Buy />;
    case "orders": return <Orders />;
    case "radar": return <Radar />;
    case "briefs": return <Briefs />;
    default: return <Desk />;
  }
}

const TABS = ["Desk", "Buy", "Radar", "Briefs"];

export default function App({ currency, signOut }: { currency: string; signOut: () => Promise<void> }) {
  const page = useQuery().get("page") ?? undefined;
  const link = (p: (typeof PAGES)[number]) =>
    p.old ? <a key={p.name} href={p.old}>{p.name}</a> : <Go key={p.name} to={href({ page: p.page })} current={p.page === page}>{p.name}</Go>;
  return (
    <div className="desk" data-desk>
      <header className="dk-top">
        <nav aria-label="Portfolio">{PAGES.map(link)}</nav>
        <details className="dk-menu">
          <summary>Settings</summary>
          <div className="dk-menu-body"><Settings currency={currency} signOut={signOut} /></div>
        </details>
      </header>
      {page === "more" ? (
        <main className="dk-main">
          <h1 className="dk-label">More</h1>
          <nav aria-label="More pages" className="dk-links">{PAGES.filter((p) => !TABS.includes(p.name)).map(link)}</nav>
          <Settings currency={currency} signOut={signOut} />
        </main>
      ) : <Page name={page} />}
      {/* Phones: the main pages sit under the thumb. */}
      <nav aria-label="Portfolio" className="dk-tabs">
        {PAGES.filter((p) => TABS.includes(p.name)).map(link)}
        <Go to={href({ page: "more" })} current={page === "more"}>More</Go>
      </nav>
    </div>
  );
}
