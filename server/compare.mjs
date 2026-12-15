// Asks the website and the Rust server the same questions and lists every difference.
//   node server/compare.mjs            (website on :3001 with PORTFOLIO_DEV_BYPASS=1, Rust on :8080)
const SITE = process.env.SITE ?? "http://localhost:3001";
const RUST = process.env.RUST ?? "http://localhost:8080";
const auth = { authorization: `Bearer ${process.env.DESK_SERVER_SECRET}` };

const QUESTIONS = [
  ...["BTC", "ETH", "SOL", "AVAX", "HYPE", "ARB", "JUP", "NOSUCHCOIN"].map((s) => `asset?market=crypto&symbol=${s}`),
  ...["1d", "1w", "1m", "ytd", "5y", "max"].map((r) => `asset?market=crypto&symbol=BTC&range=${r}`),
  "asset?market=crypto&symbol=ETH&range=1y&bars=4h",
  ...["VOO", "QQQ", "SCHD", "KO"].map((s) => `asset?market=stock&symbol=${s}`),
  "asset?market=stock&symbol=VOO&range=5y",
  "asset?market=nope&symbol=BTC",
  ...["cash", "journal", "alerts", "briefs", "briefs?id=nope", "markets", "crypto", "crypto?range=1y", "crypto?range=odd", "bot", "overview", "radar", "ideas", "news", "news?all=1", "news?market=crypto&symbol=SOL", "news?market=bond&symbol=SOL"],
];

/** Prices move between the two requests, so the newest bar and anything worked out from it may differ a little. */
const ROOM = 0.004;

function differences(a, b, path = "", out = []) {
  if (typeof a === "number" && typeof b === "number") {
    const gap = Math.abs(a - b);
    if (gap > 1e-9 * Math.max(Math.abs(a), Math.abs(b))) out.push({ path, a, b, gap: gap / (/(Pct|score|rsiDaily|rsiWeekly)$/.test(path) ? Math.max(100, Math.abs(a)) : Math.max(Math.abs(a), Math.abs(b))) });
  } else if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[k], b[k], path ? `${path}.${k}` : k, out);
  } else if (a !== b) out.push({ path, a, b, gap: Infinity });
  return out;
}

// The site reuses prices for up to 30 minutes, so start it fresh.
const refreshed = await fetch(`${SITE}/api/portfolio/refresh`, { method: "POST", headers: { origin: SITE } });
if (!refreshed.ok) console.log("Couldn't refresh the site's prices, so the newest bars may differ");

async function compare(q) {
  const ask = async (base, extra) => {
    const headers = { cookie: "pf_ccy=AUD", ...extra };
    const start = performance.now();
    const res = await fetch(`${base}/api/desk/${q}`, { headers });
    const body = await res.json();
    return { status: res.status, body, ms: Math.round(performance.now() - start) };
  };
  const [site, rust] = await Promise.all([ask(SITE, {}), ask(RUST, auth)]);
  const last = (site.body.candles?.length ?? 0) - 1;
  const all = site.status !== rust.status ? [{ path: "status", a: site.status, b: rust.status, gap: Infinity }] : site.status === 200 ? differences(site.body, rust.body) : [];
  const history = all.filter((d) => /^candles\.\d+\./.test(d.path) && !d.path.startsWith(`candles.${last}.`));
  const serious = all.filter((d) => d.gap > ROOM && d.path !== "from" && d.path !== `candles.${last}.v`);
  return { site, rust, last, small: all.length, found: [...history, ...serious] };
}

const asked = QUESTIONS.filter((q) => q.includes(process.env.ONLY ?? ""));
let bad = 0;
for (const q of asked) {
  let r = await compare(q);
  // An open position or a fast market can move between two requests, so a difference has to last.
  for (let again = 0; again < 3 && r.found.length; again++) {
    await new Promise((done) => setTimeout(done, 2000));
    r = await compare(q);
  }
  const { site, rust, last, small, found } = r;
  if (found.length) bad++;
  console.log(`${found.length ? "DIFFERS" : "same   "} ${site.status} ${q}  (${last >= 0 ? `${last + 1} bars, ` : ""}site ${site.ms} ms, Rust ${rust.ms} ms, ${small} small)`);
  for (const d of found.slice(0, 5)) console.log(`          ${d.path}: site ${d.a}, Rust ${d.b}`);
}
console.log(bad ? `${bad} of ${asked.length} differ` : `All ${asked.length} answers match`);
process.exitCode = bad ? 1 : 0;
