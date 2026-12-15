/**
 * Small relay that Vercel's free plan can't do itself: it runs the schedule
 * and listens to Telegram, then calls the site with a shared secret. It holds
 * no portfolio data and no AI key, and has no dependencies.
 */
import { createServer } from "node:http";
import { dueJobs, ordersDue } from "./schedule.mjs";

/** @param {string} name */
const need = (name) => {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`${name} is not set`);
    process.exit(1);
  }
  return v;
};
const SITE_URL = need("SITE_URL").replace(/\/+$/, "");
const JOBS_SECRET = need("JOBS_SECRET");
const BOT_TOKEN = need("TELEGRAM_BOT_TOKEN");

const MINUTE = 60_000;
const SITE_TIMEOUT = 5 * MINUTE + 10_000; // a little over Vercel's 300s limit
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** @param {unknown} e */
const message = (e) => (e instanceof Error ? e.message : String(e));

/** @param {string} path @param {unknown} [body] */
async function callSite(path, body) {
  const res = await fetch(`${SITE_URL}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${JOBS_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
    redirect: "error", // never carry the secret to another host
    signal: AbortSignal.timeout(SITE_TIMEOUT),
  });
  const text = (await res.text()).slice(0, 200);
  if (!res.ok) throw new Error(`${path} responded ${res.status}: ${text}`);
  return text;
}

// --- Schedule ---------------------------------------------------------------

/** Jobs run one after another so two never edit the same stored data at once. */
let queue = Promise.resolve();

/** @param {string} job */
async function runJob(job) {
  // Briefs are safe to retry (the site never writes the same one twice); alerts just wait an hour.
  const attempts = job === "alerts" ? 1 : 2;
  for (let i = 1; i <= attempts; i++) {
    try {
      console.log(`[job] ${job}: ${await callSite(`/api/jobs/${job}`)}`);
      return;
    } catch (e) {
      console.error(`[job] ${job} attempt ${i} failed: ${message(e)}`);
      if (i < attempts) await sleep(MINUTE);
    }
  }
}

// These run beside the queue: a brief that takes two minutes mustn't delay a buy or a
// liquidation warning. The site guarantees each order is sent once, so overlaps are harmless.
/** @type {Set<string>} */
const busy = new Set();
/** @param {"orders" | "bot"} job */
async function runFrequent(job) {
  if (busy.has(job)) return;
  busy.add(job);
  try {
    const reply = await callSite(`/api/jobs/${job}`);
    if (!reply.includes("idle")) console.log(`[job] ${job}: ${reply}`);
  } catch (e) {
    console.error(`[job] ${job} failed: ${message(e)}`);
  } finally {
    busy.delete(job);
  }
}

let lastMinute = Math.floor(Date.now() / MINUTE);
setInterval(() => {
  const current = Math.floor(Date.now() / MINUTE);
  // Catch up on minutes skipped by a short stall, but not on a long sleep.
  for (let m = Math.max(lastMinute + 1, current - 10); m <= current; m++) {
    for (const job of dueJobs(new Date(m * MINUTE))) queue = queue.then(() => runJob(job));
  }
  if (current > lastMinute) {
    if (ordersDue(new Date(current * MINUTE))) void runFrequent("orders");
    if (current % 5 === 0) void runFrequent("bot"); // crypto never closes
  }
  lastMinute = Math.max(lastMinute, current);
}, 15_000);

// --- Telegram ---------------------------------------------------------------

let lastPoll = Date.now();

async function pollTelegram() {
  let offset = 0;
  for (;;) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getUpdates`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ offset, timeout: 50, allowed_updates: ["message"] }),
        signal: AbortSignal.timeout(70_000),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(`getUpdates ${data.error_code}: ${data.description}`);
      lastPoll = Date.now();
      for (const update of data.result) {
        offset = update.update_id + 1; // moved on first: a failing message must not repeat forever
        try {
          await callSite("/api/telegram/handle", update);
        } catch (e) {
          console.error(`[telegram] ${message(e)}`);
        }
        lastPoll = Date.now();
      }
    } catch (e) {
      console.error(`[telegram] ${message(e)}`);
      await sleep(5000);
    }
  }
}

// --- Health -----------------------------------------------------------------

createServer((req, res) => {
  const healthy = Date.now() - lastPoll < 10 * MINUTE;
  res.writeHead(req.url === "/health" ? (healthy ? 200 : 503) : 404).end();
}).listen(Number(process.env.PORT) || 8080);

process.on("SIGTERM", () => process.exit(0));
console.log(`Worker started, relaying to ${SITE_URL}`);
pollTelegram();
