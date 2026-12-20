"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { CURRENCIES } from "@/lib/portfolio/cash-shared";
import Alerts from "./pages/Alerts";
import Bot from "./pages/Bot";
import Briefs from "./pages/Briefs";
import Buy from "./pages/Buy";
import Cash from "./pages/Cash";
import Chat from "./pages/Chat";
import Crypto from "./pages/Crypto";
import Journal from "./pages/Journal";
import Markets from "./pages/Markets";
import News from "./pages/News";
import Orders from "./pages/Orders";
import Overview from "./pages/Overview";
import Radar from "./pages/Radar";
import { inDemo } from "./demo/mode";
import { assetHref, go, href, refresh, send, useQuery } from "./store";
import { Go } from "./ui";

/** In menu order. Phones list them behind the menu button. */
const PAGES = [
  { name: "Overview", show: Overview },
  { name: "Buy", page: "buy", show: Buy },
  { name: "Radar", page: "radar", show: Radar },
  { name: "Briefs", page: "briefs", show: Briefs },
  { name: "Stocks", page: "orders", show: Orders }, // the address stays: Telegram messages link to it
  { name: "Crypto", page: "crypto", show: Crypto },
  { name: "Cash", page: "cash", show: Cash },
  { name: "Bot", page: "bot", show: Bot },
  { name: "Markets", page: "markets", show: Markets },
  { name: "News", page: "news", show: News },
  { name: "Journal", page: "journal", show: Journal },
  { name: "Alerts", page: "alerts", show: Alerts },
  { name: "AI chat", page: "chat", show: Chat },
] as { name: string; page?: string; show: () => ReactNode }[];

function setCurrency(v: string) {
  const secure = location.protocol === "https:" ? "; secure" : "";
  for (const path of ["/desk", "/api/desk", "/portfolio"]) {
    document.cookie = `pf_ccy=${v}; path=${path}; max-age=31536000; samesite=lax${secure}`;
  }
}

function Settings({ ccy, setCcy, signOut }: { ccy: string; setCcy: (c: string) => void; signOut: () => Promise<void> }) {
  const [note, setNote] = useState("");
  const theme = (
        <button type="button" className="dk-option" onClick={() => {
          const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
          document.documentElement.setAttribute("data-theme", next);
          localStorage.setItem("theme", next);
        }}>Light or dark</button>
  );
  // A plain link on purpose: it leaves this app for the personal site.
  const site = <a className="dk-option" href="/">Personal website</a>;
  if (inDemo()) return <div className="dk-settings">{theme}{site}</div>;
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
        }}>Save net worth now</button>
        {theme}
        {site}
        <a className="dk-option" href="/portfolio?old=1">Old site</a>
        <button type="button" className="dk-option" onClick={() => void signOut()}>Sign out</button>
        <p role="status" className="dk-soft">{note}</p>
      </div>
  );
}

export default function App({ currency, signOut }: { currency: string; signOut: () => Promise<void> }) {
  const [ccy, setCcy] = useState(currency); // here, so it outlives the menu
  const q = useQuery();
  const page = q.get("page") ?? undefined;
  // Assets used to open inside the overview. Old bookmarks go to where they live now.
  const old = page ? null : q.get("a");
  useEffect(() => {
    if (old) go(assetHref(old), true);
  }, [old]);
  const top = useRef<HTMLElement>(null);
  // Open menus close after picking a page, tapping elsewhere or pressing Escape.
  useEffect(() => {
    const open = () => [...(top.current?.querySelectorAll<HTMLDetailsElement>("details[open]") ?? [])];
    const click = (e: MouseEvent) => {
      const at = e.target as Element;
      for (const d of open()) if (!d.contains(at) || at.closest("a")) d.open = false;
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      for (const d of open()) {
        d.open = false;
        d.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("click", click);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("click", click);
      document.removeEventListener("keydown", key);
    };
  }, []);
  const link = (p: (typeof PAGES)[number]) => <Go key={p.name} to={href({ page: p.page })} current={p.page === page}>{p.name}</Go>;
  const { name, show: Page } = PAGES.find((p) => p.page === page) ?? PAGES[0];
  return (
    <div className="desk" data-desk>
      <header className="dk-top" ref={top}>
        {/* Phones: the pages are behind this button. Wider screens list them in a row. */}
        <details className="dk-menu dk-phone">
          <summary aria-label="Menu">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M3 6h18M3 12h18M3 18h18" /></svg>
          </summary>
          <nav aria-label="Portfolio" className="dk-menu-body">{PAGES.map(link)}</nav>
        </details>
        <span className="dk-here dk-phone">{name}</span>
        <nav aria-label="Portfolio" className="dk-pages">{PAGES.map(link)}</nav>
        <details className="dk-menu">
          <summary>Settings</summary>
          <div className="dk-menu-body"><Settings ccy={ccy} setCcy={setCcy} signOut={signOut} /></div>
        </details>
      </header>
      <Page />
      {inDemo() && (
        <p className="dk-demo">
          <span><b>Sample portfolio.</b> The holdings, trades, cash and briefs are made up. Prices and headlines are real.</span>
          {/* Plain links on purpose: they leave this app. */}
          <span className="dk-links"><a href="https://github.com/oliverwu1024/oliver_web/tree/main/desk">See the code</a><a href="/#projects">Back to the site</a></span>
        </p>
      )}
    </div>
  );
}
