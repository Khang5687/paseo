# Agent usage page

The Agent usage page shows what coding agents cost on every machine, how their runs went, and
which screens and buttons the owner uses in Paseo. It reads a usage store: one SQLite file that a
collector outside Paseo fills each hour. The daemon only reads it, except for the owner's taps,
which it adds to the `taps` table. The page shows counts, names and dollars, never chat text.

Code: `packages/server/src/server/usage-store/` (reader, tap writer, RPC session),
`packages/app/src/usage-store/` (page, model, data hook, tap recorder). Wire types:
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

Taps tab:

- Period: Today, Week, Month, All. It sets the screens list and the time of day.
- Most used screens: one row per screen opened, most first, with a bar and the count.
- Time of day: 24 bars, every tap in the period by the device's own hour, midnight first.
- Chats opened: one bar per day for the last 7 days, whatever the period.
- A host from before taps shows "Update Paseo on <host> to see taps."

## Taps

The app counts fixed names only: the screen opened (`screen_chat`, `screen_settings`, ...), a chat
coming on screen (`chat_opened`), and a short list of buttons (`send`, `stop_agent`, `attach`,
`voice_dictation_start`, `voice_mode_start`, `new_chat`, `archive_chat`, `permission_answer`,
`questions_send`, `needs_you_answer`, `todo_done`, `command_run`, `terminal_open`,
`side_question`). The list is `USAGE_TAP_EVENTS` in the protocol schemas; the daemon drops any name
not on it, so nothing else reaches the store. No text, ids or paths. Each count also says the
platform (`ios`, `android`, `web`, `desktop`) and the form (`phone`, `tablet`, `wide`). The Taps
tab shows only screens and chats; button counts are stored for later questions.

- A screen counts each time a different screen opens. A chat counts each time a different chat
  comes on screen; leaving the chat screen and coming back counts again.
- The app adds taps up per hour, name, platform and form, and sends one batch about 5 seconds
  after the first tap and when the app goes to the background. A batch that fails is lost.
- **One tap is counted once.** Taps go only to the host the Agent usage page reads: the first host
  in the host list whose daemon has the store (`features.usageStore`), and only when that host has
  `features.usageTaps`. With no such host the app keeps up to 500 counts and sends them once one
  shows up. They never go to a second host.
- The daemon adds each batch to `taps` (one row per hour, name, platform and form; counts add
  up). It never creates the store file or the table: the collector creates `taps`, also in stores
  made before it, and the daemon drops taps while either is missing. An hour more than 7 days old
  or more than an hour ahead is skipped. When the collector is writing, the daemon keeps the batch
  and tries again 5 seconds later.
- "Record my taps" in Settings, General, per device, on by default. Off: the device records and
  sends nothing, and drops counts it had not sent yet.

## Where the data comes from

The store path is `PASEO_USAGE_DB`, default `~/.local/state/agent-home/usage/usage.db`. Tables
`spend` (one row per hour and key), `limits`, `runs`, `waits`, `sources` and `taps`; the collector
owns the schema (agent-home `docs/usage.md`). A missing table reads as empty.

The daemon opens the file read-only on each request; only the tap writer opens it to write, and
only `taps`. Periods are cut by the app: it sends its local midnight, Monday, the 1st of the month
and the last seven midnights, so the numbers follow the device's time zone. An hour row counts in a
period when its hour starts inside it, as on the Spend page. For the time of day the app also sends
its time zone name, and the daemon turns each stored UTC hour into that zone's hour (UTC when the
name is unknown).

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

`server_info.features.usageTaps` is true on every daemon that takes taps, store or not; the store
check stays with `usageStore`.

## Check route

Unit tests: `packages/server/src/server/usage-store/reader.test.ts` (periods, half-hour time zones,
splits, newest limits, runs per day, answer time and open questions, taps by period and local hour,
missing file and tables, read-only), `packages/server/src/server/usage-store/tap-writer.test.ts`
(counts add up, no store or table means no write, old hours skipped, waits out the collector),
`packages/app/src/usage-store/model.test.ts` (period starts, formatting, account cards, bars, taps
summary) and `packages/app/src/usage-store/taps.test.ts` (batches, the switch, screen and chat
counting, device kind).

By hand with fake data:

1. `node scripts/usage-store-fixture.mjs /tmp/usage.db` writes 120 days of made-up rows.
2. `npm run build:server`, then start a dev daemon on its own home and port (the web app's origin
   must be allowed):
   `PASEO_HOME=/tmp/paseo-usage-home PASEO_LISTEN=127.0.0.1:6868 PASEO_CORS_ORIGINS=http://localhost:8081 PASEO_USAGE_DB=/tmp/usage.db node packages/server/dist/scripts/supervisor-entrypoint.js`.
3. Start the web app (`npm run start:expo`), add `127.0.0.1:6868` with Direct connection, and open
   Agent usage in the sidebar (on a phone-width window: More, then Agent usage).
4. You should see the Week total and project rows; switch to Account for the limit cards; open
   Runs, tap a day for its failed runs, and tap "Your answer time" for the longest waits.
5. Taps: open a few screens and two chats, wait 5 seconds, then open Agent usage, Taps. Your
   screens show under Most used screens and today's bar under Chats opened.
   `sqlite3 /tmp/usage.db 'SELECT * FROM taps'` lists the rows: names and counts only. The fixture
   also writes made-up taps, so the tab is never empty there.

Move the file away: within a minute the row is gone, without a reconnect. Move it back: the row
returns within a minute.
