# Desk server

The portfolio's back end in Rust. It takes over from the TypeScript in `lib/` one piece at a time, behind the same
addresses (`lib/desk/types.ts`), so the pages in `desk/` don't change.

**Nothing is served from here yet.** The site still runs on TypeScript.

| Order | Piece | State |
|---|---|---|
| 1 | Dip scores, risk, plans for new money, average costs, encrypted boxes | Done, matches TypeScript |
| 2a | Price history and `/api/desk/asset` | Done, matches the site side by side |
| 2b | Cash, journal, alerts, briefs and markets | Done, matches the site side by side |
| 2c | Wallets and the trading bot: crypto, bot | Done, matches the site side by side |
| 2d | Everything that combines them: overview, radar, ideas, news | Done, matches the site side by side |
| 3 | Saved data, alerts, briefs, Telegram | Next |
| 4 | Sign-in and sessions | |
| 5 | The Schwab orders page and placing orders | Last. Loading that page also saves fills to the journal |

## How it's kept honest

The `test/golden*.test.ts` files record answers from the TypeScript code in `fixtures/`, and `tests/golden.rs`,
`tests/wallets.rs` and `tests/desk.rs` must reproduce them. Change the maths on either side and a test fails. After an intended change:

```sh
UPDATE_GOLDEN=1 npx vitest run test/golden         # record the new answers
cargo test                                           # then make Rust agree
```

The keys in the fixtures were made up for these tests and protect nothing.

## On Railway

A second service from this repo with root directory `/server`. `Dockerfile` and `railway.json` do the rest.

| Variable | Value |
|---|---|
| `DESK_SERVER_SECRET` | a new random value, the same on Vercel |
| `DATA_ENCRYPTION_KEY` | same as on Vercel |
| `UPSTASH_REDIS_REST_URL` | from the Upstash console |
| `UPSTASH_REDIS_REST_TOKEN` | the **read-only** token from the Upstash console |

Wallets and price sources (`lib/desk/server-settings.ts` has the list) don't have to be copied: opening the check page
makes the site share them through the encrypted storage. A variable set here wins over a shared one.

It isn't given the Schwab, Telegram, Claude or GitHub keys, because this part doesn't use them. Vercel needs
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
this part can only read it. Only the site renews the Schwab sign-in, because two programs renewing it would lock
each other out. Until sign-in moves here, Rust uses the token the site saved for as long as it lasts (30 minutes).
