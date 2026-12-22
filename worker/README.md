# Portfolio worker

A small relay with no dependencies. It runs the schedule for briefs, alerts and saving net worth (`schedule.mjs`) and
forwards Telegram messages to the site, which checks them and hands them to the Rust server (`server/`). It holds no data.

Railway: new service from this repo, root directory `/worker`, with these variables:

| Variable | Value |
|---|---|
| `SITE_URL` | `https://oliverwu1024.dev` |
| `JOBS_SECRET` | same value as on Vercel |
| `TELEGRAM_BOT_TOKEN` | same value as on the Rust server |

Vercel also needs `ALLOWED_TELEGRAM_USER_ID`. Only one worker can poll a bot at a time, so stop
the Railway service before running it locally:

    SITE_URL=http://localhost:3001 node --env-file=../.env.local index.mjs
