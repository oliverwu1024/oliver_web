# Desk server

The portfolio's back end in Rust. It took over from the TypeScript in `lib/` one piece at a time, behind the same
addresses (`lib/desk/types.ts`), so the pages in `desk/` didn't change. What the dashboard does, with a live demo, is in
[`desk/README.md`](../desk/README.md).

**Everything has run from here since 16 December 2026**, and the TypeScript version was deleted on 22 December. The site
only checks who is asking, then passes the request on: the pages (`lib/desk/rust-pages.ts`), the jobs, Telegram and changes
(`lib/desk/rust-jobs.ts`), and buying and the Schwab sign-in (`lib/desk/rust-stocks.ts`). When Rust can't answer, the
problem shows; nothing steps in for it (`test/security/rust-only.test.ts`). The site still does three small things
itself: it sets and checks the sign-in cookies against Rust's list of sessions, it re-locks the encrypted boxes with a new
key (`rotate-key`), and it shares the settings Rust needs (below).

Buying is strict. When Rust's answer to a confirm is lost, the site says the order may or may not have gone through, and
the owner checks before trying again, because it could be placed twice. `src/place.rs` is the only code that spends money,
and `test/security/buying.test.ts` checks that nothing but the owner's own confirm can reach it, and that the site has no
code that buys at all.

Order lists from the AI chat follow the same rule. Claude can only check a list (`src/order_list.rs`) and keep it for 15
minutes; the owner's Confirm under it starts it (`buying::confirm_list`), and the minute's orders job sends up to 8 a minute,
4 seconds apart, each with the same checks as the Buy page. Any "rest of the cash" order goes last, once the others have
filled, and Telegram gets one message at the start and one at the end. Only the Rust server runs lists.

Rust refuses a job unless it can save, because it would send the same alert every hour otherwise. It needs the full
Upstash token and `TELEGRAM_BOT_TOKEN`. The owner's Telegram id comes from the site, like the wallets.

It was moved in five parts, each switched on by itself and compared with the TypeScript on real holdings first: the maths,
then everything the pages read, then saving, alerts, briefs, Telegram and changes, then the sign-in, and buying last.

## How it's kept honest

The answers in `fixtures/` were recorded from the TypeScript code, and `tests/golden.rs`, `tests/wallets.rs`,
`tests/desk.rs`, `tests/alerts.rs`, `tests/changes.rs` and `tests/orders.rs` must reproduce them. Most were recorded before
the TypeScript was deleted and stay as they are. `test/golden.test.ts` still records the maths both sides have (the public
demo runs the TypeScript one): dip scores, risk, plans for new money, brief times and average costs, and the
names in `data/names.json`. After an intended change to that maths:

```sh
UPDATE_GOLDEN=1 npx vitest run test/golden.test.ts   # record the new answers
cargo test                                           # then make Rust agree
```

The prompts in `data/briefs.json` and `data/chat.json` are edited here. The desk only shows the briefs' names, and
`test/golden.test.ts` checks it uses the same ones.

The keys in the fixtures were made up for these tests and protect nothing.

## On Railway

A second service from this repo with root directory `/server`. `Dockerfile` and `railway.json` do the rest.

| Variable | Value |
|---|---|
| `DESK_SERVER_SECRET` | a new random value, the same on Vercel |
| `DATA_ENCRYPTION_KEY` | same as on Vercel |
| `UPSTASH_REDIS_REST_URL` | from the Upstash console |
| `UPSTASH_REDIS_REST_TOKEN` | the full token from the Upstash console |
| `TELEGRAM_BOT_TOKEN` | same as the worker's |
| `ANTHROPIC_API_KEY` | a key of its own from the Claude Console |
| `AUTH_GITHUB_SECRET` | a client secret from the GitHub OAuth app |
| `SCHWAB_CLIENT_ID`, `SCHWAB_CLIENT_SECRET` | from Schwab's developer site |
| `ORDERS_ENABLED` | `1`. Without it nothing can be bought |

Wallets, price sources, order limits and the owner's ids (`lib/desk/server-settings.ts` has the list) stay on Vercel and
aren't copied: the site shares them through the encrypted storage before each job, sign-in and order review. A variable set
here wins over a shared one. `SOLANA_TRACKER_API_KEY` (free at solanatracker.io)
adds what Solana wallets have in DeFi apps, asked for at most once an hour. `JUPITER_API_KEY` is optional: prices work
without it, with a lower limit. Vercel also needs `DESK_SERVER_URL` and `DESK_SERVER_SECRET`.

## Running it with the site

```sh
npm run dev                                   # the site, with PORTFOLIO_DEV_BYPASS=1
DESK_DATA_DIR=.data cargo run --release --manifest-path server/Cargo.toml
```

It needs `DATA_ENCRYPTION_KEY` and a `DESK_SERVER_SECRET` of at least 32 characters, which callers send as a bearer
token. Without it everything but `/health` is a plain 404. It listens on this computer only, unless a host sets `PORT`.
Wallets, price sources and the rest use the same
variable names as the site. Saved data comes from Upstash (`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`) or from `DESK_DATA_DIR`, and
this part can only change it with a token that allows it. Rust renews the Schwab sign-in itself.
