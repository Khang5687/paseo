# Agent usage page

The Agent usage page shows what coding agents cost on every machine and how their runs went. It
reads a usage store: one SQLite file that a collector outside Paseo fills each hour. Paseo only
reads it. The page shows counts, names and dollars, never chat text.

Code: `packages/server/src/server/usage-store/` (reader, RPC session),
`packages/app/src/usage-store/` (page, model, data hook). Wire types:
`packages/protocol/src/usage-store/schemas.ts`. The Spend page (`docs/spend.md`) is a separate
feature and is unchanged.

## What it shows

Agents tab:

- Period: Today, Week, Month, All.
- The total in list-price dollars ("list price, not the bill": what the tokens would cost at API
  prices, not what a subscription bills) and the token count.
- Split by Tool, Project, Agent, Model or Account. Each row: the name, a bar against the biggest
  row, and its dollars. An empty name shows as "Unknown".
- Account split: one card per account with its dollars in the period and its newest plan-limit
  bars for the 5-hour and week windows. An account with limits but no spend in the period still
  shows.

Runs tab, for the last 7 days (today and the six days before):

- Runs, failed runs and the typical (median) run length.
- One bar per day; the red part is the failed runs. Tap a day to see its failed runs: agent, job
  and how long each ran, longest first. A run is failed when its outcome is not `ok` or
  `cancelled`.
- "Your answer time": half of the owner questions answered in those days got their answer within
  this time (the median, asked to answered). Then how many are still open now and how long the
  oldest has waited; that part is left out when none are open. Each question counts once at its
  own length, so questions open at the same time never add up. Tap it for the ten longest waits.

## Where the data comes from

The store path is `PASEO_USAGE_DB`, default `~/.local/state/agent-home/usage/usage.db`. Tables
`spend` (one row per hour and key), `limits`, `runs`, `waits` and `sources`; the collector owns the
schema. A missing table reads as empty.

The daemon opens the file read-only on each request and never writes it. Periods are cut by the
app: it sends its local midnight, Monday, the 1st of the month and the last seven midnights, so the
numbers follow the device's time zone. An hour row counts in a period when its hour starts inside
it, as on the Spend page.

All time reads every stored hour, one month at a time with a pause between months so the daemon
keeps answering. The result is kept until the file changes (size or time of the file or its `-wal`).
On a year of busy fake data (394k rows) the first read takes about 1.2 s, with no pause over 0.12 s;
later reads take about 40 ms.

## Gating

`server_info.features.usageStore` is true only while the store file exists on that host. The daemon
checks the file at start and then once a minute, and sends the new server info to every client when
it appears or goes. Without it the sidebar row (and the More sheet row on the phone) is hidden and
there is no error. The store holds every machine's numbers, so the app asks only the first host that
has it.

## Check route

Unit tests: `packages/server/src/server/usage-store/reader.test.ts` (periods, half-hour time zones,
splits, newest limits, runs per day, answer time and open questions, missing file and tables,
read-only) and
`packages/app/src/usage-store/model.test.ts` (period starts, formatting, account cards, bars).

By hand with fake data:

1. `node scripts/usage-store-fixture.mjs /tmp/usage.db` writes 120 days of made-up rows.
2. `npm run build:server`, then start a dev daemon on its own home and port (the web app's origin
   must be allowed):
   `PASEO_HOME=/tmp/paseo-usage-home PASEO_LISTEN=127.0.0.1:6868 PASEO_CORS_ORIGINS=http://localhost:8081 PASEO_USAGE_DB=/tmp/usage.db node packages/server/dist/scripts/supervisor-entrypoint.js`.
3. Start the web app (`npm run start:expo`), add `127.0.0.1:6868` with Direct connection, and open
   Agent usage in the sidebar (on a phone-width window: More, then Agent usage).
4. You should see the Week total and project rows; switch to Account for the limit cards; open
   Runs, tap a day for its failed runs, and tap "Your answer time" for the longest waits.

Move the file away: within a minute the row is gone, without a reconnect. Move it back: the row
returns within a minute.
