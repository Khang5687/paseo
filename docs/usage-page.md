# Agent usage page

The Agent usage page shows what coding agents cost on every machine, how their runs went, and
which screens and buttons the owner uses in Paseo. It reads a usage store: one SQLite file that a
collector outside Paseo fills each hour. The daemon only reads it, except for the owner's taps,
which it adds to the `taps` table. The page shows counts, names and dollars, never chat text.

Code: `packages/server/src/server/usage-store/` (reader, tap writer, RPC session),
`packages/app/src/usage-store/` (page, model, data hook, tap recorder). Wire types:
`packages/protocol/src/usage-store/schemas.ts`. The Spend page (`docs/spend.md`) is a separate
feature and is unchanged.

Without numbers the page says why: loading while any host still connects, the names of hosts that
are away, and "No usage to show yet." with how to fill the store only once every host has answered
without one (`usageStoreStatus`).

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
- "What 1% of the limit buys", under the split: see below.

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

## What 1% of the limit buys

The card shows how many list-price dollars of work one point (1%) of a login's week limit pays for,
and whether that moves: the provider resized the limit, or something outside these machines uses it.
It is an estimate, and one day can be far off, so the card says to compare weeks.

It has a picker for the limit (Claude, Fable, ChatGPT) when the store has more than one, its own
range (6 hours, 24 hours, 7 days), a row per login with its plan and its number, a bar per step, and
a thin line of agents running on that limit's models. The chart shows one login; a tap on a row
changes it. Until then it is the login with the most dollars in the range. A tap on the chart picks
the nearest bar and shows from when to when it ran, its dollars, points, limit left and agents; the
mouse does the same on hover. A daemon that does not send `logins` gets an update line instead.

Every bar has the same width and stands where its step ended, so quiet hours stay empty. When an
hour is too narrow for a bar and a gap, neighbours share one bar (four hours on a phone's week):
their dollars over their points.

The daemon works out the steps (`packages/server/src/server/usage-store/limit-value.ts`); the app
sums them per range.

- **One login at a time, never a sum or a mean of several.** A point of a Max 20x login pays for about
  four times the work of a Max 5x one, so a pooled number moves whenever work moves between them.
  `spend.account` holds the same label as `limits.account`, and a login's rise stands against its own
  dollars only. `limits.plan` names the plan ("Max 20x"); a store without that column shows the label
  alone.
- **Dollars without a known login count nowhere.** Only OMP rows name one; Codex and Claude Code
  sessions do not record it. Dollars of a login whose limits nobody reads are left out too. When they
  are more than 5% of the range, the card says how much.
- **A plan none of whose requests names a login has no number.** The store is from before logins were
  recorded, and the card says that it needs newer data.
- **Agents running counts all logins**, because a run does not record its login.
- **A step ends at the first reading where the limit rose by at least a point.** The limits are whole
  points read once an hour, so a step is an hour or longer, and one step's number is rough. The
  range's average is all dollars over all points, never the mean of the bars.
- **A reading belongs to the hour in its `at`, though it is taken some 7 minutes later.** The rise
  from the 14:00 reading to the 15:00 one stands against the `spend` hour that starts at 14:00.
- **A rise without any request has unknown dollars, not $0.** The collector misses runs that save no
  session (`codex exec --ephemeral`), so when `spend` has no row of that login on the limit's models
  in a whole step, `costUsd` is null. The chart then has a grey dot and no bar, the average and the 7-day
  comparison leave out the step's rise, and the numbers under the chart say "Not all use was
  recorded". "Limit used" still counts the rise. A step with at least one request counts as recorded,
  so a partly missed one reads too low.
- **A reset counts nothing.** A login that reads lower, or whose window ended since its last reading,
  goes on from the new value, and that stretch's dollars are left out too.
- **Week windows only, by full name.** The 5-hour limit drains while it fills. `week` counts every
  model of the plan. `fable:week`, the Claude plan's own limit for Fable, counts only Fable's
  dollars; with all of them, 1% of Fable would show what Opus spent. The store has it since
  2026-12-24.
- **A plan pays only for its own provider's models**: `anthropic/…` for Claude, `openai-codex/…` and
  `codex/…` for ChatGPT, and bare names from tools with one provider. The same model from an API
  gateway uses no plan.
- **Limits read under two providers count once** when the account label is the same (`codex` and
  `omp-chatgpt`). Two different labels are two logins.
- "x% more than the 7 days before" compares with the 7 days before the range, and only when both
  sides rose by 10 points or more. Below that it compares rounding.
- A bar more than three times the average is cut at the top of the chart and labelled with its value.

What makes a number wrong without a bug: work on the same login elsewhere (the Claude app, another
person, a tool the collector does not read) lowers the bars; another machine's spend arrives when it
syncs, so the newest bars can rise later; a run is in the store only once it ended, so the newest
agents number is low; a login the collector could not read for some hours brings its whole rise in
one low bar.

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
only `taps`, on a worker thread because its syncs wait for the disk. Periods are cut by the app: it sends its local midnight, Monday, the 1st of the month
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
`packages/server/src/server/usage-store/limit-value.test.ts` (steps, two logins with work
moving between them, unknown logins, resets, a gap, no dollars, window names, plans), `packages/app/src/usage-store/limit-value.test.ts` (range average,
login order, the 5% line, change, chart layout, time axis),
`packages/app/src/usage-store/model.test.ts` (period starts, formatting, account cards, bars, taps
summary) and `packages/app/src/usage-store/taps.test.ts` (batches, the switch, screen and chat
counting, device kind).

`packages/app/e2e/browser/limit-value.spec.ts` opens the card on a made-up store at phone and desktop
width; `packages/app/e2e/support/helpers/usage-store.ts` writes that store.

By hand with fake data:

1. `node scripts/usage-store-fixture.mjs /tmp/usage.db` writes 120 days of made-up rows.
2. `npm run build:server`, then start a dev daemon on its own home and port (the web app's origin
   must be allowed):
   `PASEO_HOME=/tmp/paseo-usage-home PASEO_LISTEN=127.0.0.1:6868 PASEO_CORS_ORIGINS=http://localhost:8081 PASEO_USAGE_DB=/tmp/usage.db node packages/server/dist/scripts/supervisor-entrypoint.js`.
3. Start the web app (`npm run start:expo`), add `127.0.0.1:6868` with Direct connection, and open
   Agent usage in the sidebar (on a phone-width window: More, then Agent usage).
4. You should see the Week total and project rows; switch to Account for the limit cards; open
   Runs, tap a day for its failed runs, and tap "Your answer time" for the longest waits. Under the
   rows of the Agents tab, "What 1% of the limit buys" reads about $14 for Claude 1
   (Max 20x), $9 for Claude 2 (Max 5x) and $3 for ChatGPT.
5. Taps: open a few screens and two chats, wait 5 seconds, then open Agent usage, Taps. Your
   screens show under Most used screens and today's bar under Chats opened.
   `sqlite3 /tmp/usage.db 'SELECT * FROM taps'` lists the rows: names and counts only. The fixture
   also writes made-up taps, so the tab is never empty there.

Move the file away: within a minute the row is gone, without a reconnect. Move it back: the row
returns within a minute.
