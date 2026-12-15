# Desk server

The portfolio's back end in Rust. It takes over from the TypeScript in `lib/` one piece at a time, behind the same
addresses (`lib/desk/types.ts`), so the pages in `desk/` don't change.

**Nothing is served from here yet.** The site still runs on TypeScript.

| Order | Piece | State |
|---|---|---|
| 1 | Dip scores, risk, plans for new money, average costs, encrypted boxes | Done, matches TypeScript |
| 2 | Prices and the read-only addresses | Next |
| 3 | Saved data, alerts, briefs, Telegram | |
| 4 | Sign-in and sessions | |
| 5 | Placing orders | Last |

## How it's kept honest

`test/golden.test.ts` records answers from the TypeScript code in `fixtures/golden.json`, and `tests/golden.rs` must
reproduce them. Change the maths on either side and a test fails. After an intended change:

```sh
UPDATE_GOLDEN=1 npx vitest run test/golden.test.ts   # record the new answers
cargo test                                           # then make Rust agree
```

The keys in the fixtures were made up for these tests and protect nothing.
