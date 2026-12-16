/**
 * The portfolio moved from /portfolio to /desk. Old bookmarks, history and
 * Telegram buttons still work: each old address opens the page that replaced it.
 * The old pages stay reachable through /portfolio?old=1 until they are removed.
 */

export const OLD_SITE_COOKIE = "pf_old_site";

const PAGES: Record<string, string> = {
  crypto: "crypto", stocks: "orders", "stocks/buy": "buy", bot: "bot", cash: "cash", markets: "markets",
  insights: "radar", news: "news", journal: "journal", briefs: "briefs", alerts: "alerts",
};
/** What the new pages understand. Anything else in an old address is dropped. */
const KEPT = ["symbol", "market", "amount", "connect", "range", "bars"];

export function newAddress(pathname: string, query: URLSearchParams): string {
  const path = pathname.replace(/^\/portfolio\/?/, "").replace(/\/$/, "");
  const to = new URLSearchParams();
  const asset = path.match(/^markets\/(crypto|stock)\/([^/]+)$/);
  if (asset) {
    let symbol = asset[2];
    try { symbol = decodeURIComponent(symbol); } catch { /* keep it as it came */ }
    if (asset[1] === "stock") {
      to.set("page", "buy");
      to.set("symbol", symbol);
    } else {
      to.set("page", "crypto");
      to.set("a", `crypto:${symbol}`);
    }
  } else if (Object.hasOwn(PAGES, path)) to.set("page", PAGES[path]);
  for (const k of KEPT) {
    const v = query.get(k);
    if (v) to.set(k, v);
  }
  return to.size ? `/desk?${to}` : "/desk";
}
