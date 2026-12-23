# Portfolio dashboard

The dashboard I built to run my own investments. It puts stocks, crypto, DeFi and cash in one place, says which of them
have dipped and by how much, writes market briefs, and places buy orders.

**[Open the live demo](https://oliverwu1024.dev/demo)**. It is the real app on a made-up portfolio, with real market prices and headlines, and needs no sign-in.

[What it does](#what-it-does) · [How it fits together](#how-it-fits-together) · [Tech stack](#tech-stack) · [The interesting parts](#the-interesting-parts) · [Tutorial](#tutorial-take-it-apart)

![The overview: net worth over time, everything owned, and what is worth considering](screenshots/overview.png)

## What it does

- **Overview:** net worth and its history, every holding, and what moved it today.
- **Radar:** a dip score from 0 to 100 for each asset, with suggested buying levels, a plan for investing new money, and a risk report.
- **Buy:** market, limit, stop and scheduled orders, in dollars or shares. It buys and never sells, on purpose.
- **Briefs:** market briefs written by Claude on a schedule, about the assets actually owned.
- **Crypto:** wallets on several networks, DeFi deposits and loans, and whether stablecoins are holding their dollar.
- **Telegram:** price alerts, the briefs, and questions answered in the chat.

There are also pages for positions and orders, cash, a trading bot, markets, news and a buying journal. The demo has all twelve.
Nothing you change there is saved.

| Buying a dip | Dip scores |
|---|---|
| ![The buy page: a price chart with buying levels beside the order form](screenshots/buy.png) | ![The radar: each asset's dip score, and where to buy](screenshots/radar.png) |

## How it fits together

```mermaid
flowchart LR
  desk["React app<br/>(desk/)"] --> site["Next.js on Vercel"]
  site --> server["Rust server, Axum<br/>(server/)"]
  worker["Scheduler<br/>(worker/)"] --> site
  telegram["Telegram"] <--> worker
  server --> telegram
  server --> store[("Redis,<br/>encrypted")]
  server --> schwab["Schwab"]
  server --> chains["Wallets and<br/>market prices"]
  server --> claude["Claude"]
  demo["Public demo<br/>(desk/demo/)"] -.->|"same screens,<br/>no connection"| desk
```

| Folder | What's in it |
|---|---|
| [`desk/`](.) | The screens. Plain React that doesn't depend on Next.js |
| [`desk/demo/`](demo) | The invented portfolio behind the public demo, and the prices it falls back on |
| [`server/`](../server) | The Rust back end, with [its own README](../server/README.md) |
| [`lib/`](../lib) | The site's sign-in check and hand-off to Rust, the shapes of every answer, and the maths the demo runs |
| [`worker/`](../worker) | The small scheduler that starts jobs on time |

## Tech stack

| Part | Built with | Why |
|---|---|---|
| Screens | React 19, TypeScript, plain CSS | No Next.js imports in `desk/`, so the same screens could become a desktop app |
| Price charts | TradingView Lightweight Charts | Fast with years of candles. The net worth line is hand-written SVG |
| Website | Next.js 16 on Vercel | Serves the pages, checks who is asking, and passes requests on |
| Back end | Rust, Axum and Tokio, on Railway | One small always-on program. `unsafe` code is forbidden, and `unwrap()` fails the checks |
| Storage | Upstash Redis | Holds encrypted documents, so there is no database schema to look after |
| Encryption | AES-256-GCM | Done before anything is saved |
| AI | Claude API | Writes the briefs and answers questions |
| Scheduler | Node.js with no dependencies, on Railway | Starts jobs on time and passes on Telegram messages |
| Sign-in | GitHub OAuth | One owner, and no passwords to store |
| Tests | Vitest and `cargo test`, on GitHub Actions | Both languages must give the same answers |

Data comes from Schwab (stocks), Zerion, Solana Tracker and public blockchain services (wallets), Hyperliquid (the trading bot), several
market price services, and public RSS feeds (news).

## The interesting parts

**Moving to Rust without a big switch.** The back end began in TypeScript. Each piece was rewritten in Rust behind the same
addresses, and turned on by itself. Tests recorded the TypeScript answers and the Rust code had to reproduce them, and a
separate page compared the two on live data before anything moved. Once Rust had run everything alone for a week, the
TypeScript version was deleted. The maths the demo still runs in TypeScript is checked against Rust the same way.

**Orders that can't go out by accident.** Buying takes two steps. The server checks the order and holds it for 90 seconds, and
the browser only gets an id to confirm, so nothing it sends later can change what is bought. Every order has a spending
limit. If the connection drops, the app says the order may or may not have gone through, and never tries again by itself.
[A test](../test/security/buying.test.ts) lists the only files allowed to reach the code that spends money.

**Private by default.** Everything saved is encrypted with AES-256-GCM first, so the database only holds unreadable text.
Anyone but the owner gets an ordinary "not found" page.

**AI with limits.** Claude can read the portfolio but can't change or buy anything. There is a monthly spending cap, and
when it is reached the briefs carry on with numbers only.

**A demo that can't leak.** Everything the screens load goes through [one file](source.ts). In the demo, that file answers from
a made-up portfolio in the browser. Its only request is for public market data: real daily prices and headlines for a fixed list
of well-known names (Vanguard funds, Microsoft, NVIDIA, Bitcoin and so on), sent without cookies. The Rust server builds that
list twice a day from [a list in code](../server/src/demo.rs), never from what I hold, and the site serves it from a shared cache.
If it is missing, the demo makes up its own prices. If anything else is missing it shows an error, and never asks the real
server. [Tests](../test/desk/demo.test.ts) check this for every page. The scores and risk figures in the demo are worked out
by the dashboard's own code.

## Tutorial: take it apart

Six small steps, each of which shows something on screen. You need Node 24. Step 6 also needs Rust. There are no accounts to
make, and nothing here touches real money.

### 1. Run the demo

```sh
git clone https://github.com/oliverwu1024/oliver_web.git
cd oliver_web
npm ci
npm run dev
```

Open http://localhost:3001/demo.

### 2. Make yourself richer

The invented portfolio is in [`desk/demo/answers.ts`](demo/answers.ts). Each line has a ticker, roughly how many dollars of it,
and how many days ago it was bought on average. Find `SHARES` and change 21_000 to 60_000:

```ts
const SHARES: [string, number, number][] = [["VT", 60_000, 420], /* … */];
```

Refresh the page. Net worth goes up, and so does everything worked out from it: the split, the risk report, and the plan for
new money on the Radar page.

### 3. Invent a company

Running locally, there is no server to send real prices, so every price is made up in [`desk/demo/prices.ts`](demo/prices.ts).
(Online, a name that isn't on the server's list is made up too.) Add a line at the top of `ASSETS`:

```ts
{ symbol: "KOAL", name: "Koala Robotics", market: "stock", price: 80, swing: 0.02, follows: 0.5,
  shape: [[2200, 0.3], [300, 1.8], [60, 1.4], [0, 1]] },
```

- `swing` is how much it usually moves in a day. Here, 2%.
- `follows` is how closely it moves with everything else, from 0 to 1.
- `shape` is its rough path, as days ago and a multiple of today's price. This one was 1.8 times as dear 300 days ago, and has been falling.

Find it on the Markets page and open it. Because it has fallen so far, it gets a high **dip score**. That number isn't made up. It
comes from [`lib/analysis/radar.ts`](../lib/analysis/radar.ts), which turns seven readings into one score:

| Reading | Share of the score | Counts fully when |
|---|---|---|
| Daily RSI | 20% | 20 or lower |
| Distance below the 200-day average | 20% | 30% below |
| Weekly RSI | 15% | 25 or lower |
| Drop from the 1-year high | 15% | 60% below |
| Distance below the 50-day average | 10% | 15% below |
| Place in the Bollinger bands | 10% | At the lower band |
| The last 7 days' move | 10% | Twice its usual weekly range |

70 or more is a strong buy zone. Try a `shape` that only rises, and watch the score drop.

### 4. Follow a number to its source

A screen asks for data by name and never knows where it comes from:

```tsx
const overview = useData<DeskOverview>("overview");
```

1. `useData` in [`store.ts`](store.ts) remembers answers, so going back to a page shows it at once.
2. It calls `read` in [`source.ts`](source.ts), the only file that talks to a server. In the demo it answers from `desk/demo/` instead.
3. In the real one, the site passes `/api/desk/overview` on to the Rust server, after checking who is asking.
4. The route is at the bottom of [`server/src/web.rs`](../server/src/web.rs), and the sums are in [`overview.rs`](../server/src/overview.rs).

The shape of every answer is in [`lib/desk/types.ts`](../lib/desk/types.ts). That file is the agreement between the two sides, and it's why
the back end could change language without the screens noticing.

### 5. Add a page

Create `desk/pages/Hello.tsx`:

```tsx
"use client";

import type { DeskOverview } from "@/lib/desk/types";
import { useData } from "../store";
import { money, Show } from "../ui";

export default function Hello() {
  const overview = useData<DeskOverview>("overview");
  return (
    <main className="dk-main">
      <Show from={overview} what="your portfolio">
        {(o) => <h1 className="dk-say">You own {o.rows.length} things, worth {money(o.net, o.currency)}.</h1>}
      </Show>
    </main>
  );
}
```

Then, in [`desk/App.tsx`](App.tsx), import it and add it to the end of `PAGES`:

```tsx
import Hello from "./pages/Hello";
// …
{ name: "Hello", page: "hello", show: Hello },
```

It's now in the menu. `Show` deals with loading and errors, so the page only has to say what it looks like when the data is there.

### 6. Ask the Rust server something

This one uses **real** market prices. The two keys are random and only for this terminal:

```sh
export DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)
export DESK_SERVER_SECRET=$(openssl rand -hex 32)
export DESK_DATA_DIR=$(mktemp -d)
cargo run --release --manifest-path server/Cargo.toml &

# Once it says "Listening on 127.0.0.1:8080":
curl -H "Authorization: Bearer $DESK_SERVER_SECRET" \
  "http://localhost:8080/api/desk/asset?market=crypto&symbol=BTC&range=1m"
```

You get Bitcoin's price history, with its dip score under `dip` near the end. Leave out the `Authorization` line and you get a plain
"not found", which is all a stranger ever sees. `kill %1` stops the server.

### Check your work

```sh
npx vitest run test/desk                          # the screens and the demo
cargo test --manifest-path server/Cargo.toml      # the Rust server
```

The dip score is a starting point for my own decisions, not financial advice.
