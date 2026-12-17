# Portfolio dashboard

The dashboard I built to run my own investments. It puts stocks, crypto, DeFi and cash in one place, says which of them
have dipped and by how much, writes market briefs, and places buy orders.

**[Open the live demo](https://oliverwu1024.dev/demo)**. It is the real app on made-up data, and needs no sign-in.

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
| [`desk/demo/`](demo) | The invented portfolio behind the public demo |
| [`server/`](../server) | The Rust back end, with [its own README](../server/README.md) |
| [`lib/`](../lib) | The first back end, in TypeScript, and the maths shared with the demo |
| [`worker/`](../worker) | The small scheduler that starts jobs on time |

## The interesting parts

**Moving to Rust without a big switch.** The back end began in TypeScript. Each piece was rewritten in Rust behind the same
addresses, and turned on by itself. Tests record the TypeScript answers and the Rust code has to reproduce them, so
changing the maths on one side fails the build. A separate page compared the two on live data before anything moved.

**Orders that can't go out by accident.** Buying takes two steps. The server checks the order and holds it for 90 seconds, and
the browser only gets an id to confirm, so nothing it sends later can change what is bought. Every order has a spending
limit. If the connection drops, the app says the order may or may not have gone through, and never tries again by itself.
[A test](../test/security/buying.test.ts) lists the only files allowed to reach the code that spends money.

**Private by default.** Everything saved is encrypted with AES-256-GCM first, so the database only holds unreadable text.
Anyone but the owner gets an ordinary "not found" page.

**AI with limits.** Claude can read the portfolio but can't change or buy anything. There is a monthly spending cap, and
when it is reached the briefs carry on with numbers only.

**A demo that can't leak.** Everything the screens load goes through [one file](source.ts). In the demo, that file answers from
sample data in the browser and sends nothing. If something is missing it shows an error, and never asks the real server.
[Tests](../test/desk/demo.test.ts) check this for every page. The scores and risk figures in the demo are worked out by
the dashboard's own code, from invented prices.

## Run the demo yourself

It needs Node 24 and no keys or accounts.

```sh
git clone https://github.com/oliverwu1024/oliver_web.git
cd oliver_web
npm ci
npm run dev
```

Then open http://localhost:3001/demo.

The dip score is a starting point for my own decisions, not financial advice.
