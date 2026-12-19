# Desk server

The portfolio's back end in Rust. It took over from the TypeScript in `lib/` one piece at a time, behind the same
addresses (`lib/desk/types.ts`), so the pages in `desk/` didn't change. What the dashboard does, with a live demo, is in
[`desk/README.md`](../desk/README.md).

**Everything has run from here since 16 December 2026.** The TypeScript version is still in the repo as a way back, and
will be deleted once this has proved itself.

## Moving a job over

The worker and the pages keep calling the site. `RUST_JOBS` on Vercel lists what the site hands to Rust, separated by
commas: `bot`, `alerts`, `briefs` (all seven), `telegram`, `changes`, `snapshot`, `backup`, `pages`, `login`, `stocks` (the Schwab sign-in, the Stocks page and `/orders`) and `buying`. Take a name out, redeploy, and the site does that job again. Both sides keep what was sent in the same
place, so neither repeats the other, and if Rust fails the site steps in (`lib/desk/rust-jobs.ts`).
For briefs, Telegram messages and page changes it only steps in when Rust never started, because doing those twice would
cost money or log a buy twice.

The word `only` means all of it, and that the site never steps in: no old sign-in, no old pages, and a problem shows instead of
being covered up. It is how the site will work once its own version is deleted, and taking the word out undoes it
(`test/security/rust-only.test.ts`).

Buying is stricter. When Rust doesn't answer, the site does **not** buy instead, because the order could be placed twice: it
says so and the owner checks. Scheduled orders are the exception, since both sides take them off one shared list and mark
each id as used before sending. `src/place.rs` is the only code that spends money, and `test/security/buying.test.ts`
checks that nothing but the owner's own confirm can reach it, here and on the site.

Order lists from the AI chat follow the same rule. Claude can only check a list (`src/order_list.rs`) and keep it for 15
minutes; the owner's Confirm under it starts it (`buying::confirm_list`), and the minute's orders job sends up to 8 a minute,
4 seconds apart, each with the same checks as the Buy page. Any "rest of the cash" order goes last, once the others have
filled, and Telegram gets one message at the start and one at the end. Only the Rust server runs lists.

Rust refuses a job unless it can save, because it would send the same alert every hour otherwise. It needs the full
Upstash token and `TELEGRAM_BOT_TOKEN`. The owner's Telegram id comes from the site, like the wallets.

| Order | Piece | State |
|---|---|---|
| 1 | Dip scores, risk, plans for new money, average costs, encrypted boxes | Done, matches TypeScript |
| 2a | Price history and `/api/desk/asset` | Done, matches the site side by side |
| 2b | Cash, journal, alerts, briefs and markets | Done, matches the site side by side |
| 2c | Wallets and the trading bot: crypto, bot | Done, matches the site side by side |
| 2d | Everything that combines them: overview, radar, ideas, news | Done, matches the site side by side |
| 3a | Saving, the hourly alerts and the trading bot warnings | Running here |
| 3b | Briefs | Running here |
| 3c | Telegram questions, changes made on the pages, the net worth snapshot and the backup | Running here |
| 4a | The desk's pages read from here (`pages`), and the site loads them itself if Rust can't | Running here |
| 4b | Sign-in with GitHub and the list of sessions (`login`). The site checks visitors against that list, and signs people in itself if Rust can't | Running here |
| 5a | The Schwab sign-in, the Stocks page and `/orders` (`stocks`) | Running here |
| 5b | Buying, now and scheduled (`buying`) | Running here |

## How it's kept honest

The `test/golden*.test.ts` files record answers from the TypeScript code in `fixtures/`, and `tests/golden.rs`,
`tests/wallets.rs`, `tests/desk.rs`, `tests/alerts.rs`, `tests/changes.rs` and `tests/orders.rs` must reproduce them. Change the maths on either side and a test fails. After an intended change:

```sh
UPDATE_GOLDEN=1 npx vitest run test/golden         # record the new answers
cargo test                                           # then make Rust agree
```

`data/names.json`, `data/briefs.json` and `data/chat.json` (the prompts) are written by the same command, so both sides always use the same ones.

The keys in the fixtures were made up for these tests and protect nothing.

## On Railway

A second service from this repo with root directory `/server`. `Dockerfile` and `railway.json` do the rest.

| Variable | Value |
|---|---|
| `DESK_SERVER_SECRET` | a new random value, the same on Vercel |
| `DATA_ENCRYPTION_KEY` | same as on Vercel |
| `UPSTASH_REDIS_REST_URL` | from the Upstash console |
| `UPSTASH_REDIS_REST_TOKEN` | the **read-only** token from the Upstash console, or the full one once a job moves here |
| `TELEGRAM_BOT_TOKEN` | same as the worker's, once a job moves here |
| `ANTHROPIC_API_KEY` | a key of its own from the Claude Console, once the briefs, Telegram or changes move here |
| `AUTH_GITHUB_SECRET` | a client secret of its own from the same GitHub OAuth app, once sign-in moves here |
| `SCHWAB_CLIENT_ID`, `SCHWAB_CLIENT_SECRET` | same as on Vercel, from Schwab's developer site, once `stocks` moves here |
| `ORDERS_ENABLED` | `1` once `buying` moves here. Without it nothing can be bought |

Wallets and price sources (`lib/desk/server-settings.ts` has the list) don't have to be copied: opening the check page
makes the site share them through the encrypted storage. A variable set here wins over a shared one.

Vercel needs
`DESK_SERVER_URL` and `DESK_SERVER_SECRET`. Then `/api/desk/check`, opened while signed in, compares the two on the
real holdings and says only where they differ.

## Running it beside the site

```sh
npm run dev                                   # the site, with PORTFOLIO_DEV_BYPASS=1
DESK_DATA_DIR=.data cargo run --release --manifest-path server/Cargo.toml
node server/compare.mjs                       # the same questions to both, and every difference
```

It needs `DATA_ENCRYPTION_KEY` and a `DESK_SERVER_SECRET` of at least 32 characters, which callers send as a bearer
token. Without it everything but `/health` is a plain 404. It listens on this computer only, unless a host sets `PORT`.
Wallets, price sources and the rest use the same
variable names as the site. Saved data comes from Upstash (`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`) or from `DESK_DATA_DIR`, and
this part can only change it with a token that allows it. Both sides can renew the Schwab sign-in, and
take turns through a shared lock. Without Schwab's keys, Rust uses the token the site saved for as long as it lasts (30 minutes).
