# Spend

The Spend page shows what each project and chat cost today and this week. The spend warning sends
one push when a single chat spends too much in a short time, with a Pause it button that stops the
chat after its turn.

Code: `packages/server/src/server/spend/` (ledger, tracker, RPC session), `packages/app/src/spend/`
(page, chat menu row, settings card, project mute). Wire types: `packages/protocol/src/spend/schemas.ts`.

## What counts

Providers report a running cost total per session (`usage.totalCostUsd`). The daemon records how
much each total grew, per chat, in `$PASEO_HOME/spend.json`. The rule for one reported total:

- A missing or zero total counts nothing. A crashed Claude run reports zero.
- A total below the last one is a reset (new session, compaction, provider restart). All of it
  counts.
- Otherwise the difference counts.
- The first total of a chat older than the ledger is its base and counts nothing. Without this, the
  first run after an upgrade would book every old chat's lifetime cost as spent today.

The last total is saved with the buckets, so a daemon restart never counts the same dollars twice.
A reset the provider hides (the total drops and climbs past the old value between two reports)
under-counts the part before the old value. The ledger never double-counts; it can under-count.

Archived chats still count. A chat whose project was removed counts under "No project". Internal
agents (`internal: true`) never appear.

## Buckets and the week

Each chat keeps minute buckets for 2 days, then hour buckets up to 35 days; older buckets are dropped.
Hour buckets, not day buckets, so "today" and "this week" stay exact in the device's own timezone:
the app sends its local midnight and its Monday as `todayStartMs` / `weekStartMs` in
`spend.get_report.request`. A minute or hour bucket counts in a period when it starts inside it.

"This week" is the calendar week from Monday 00:00 local time.

## Unknown cost

Some providers never report a cost. A chat that finishes a turn without ever reporting one is marked
unknown for that hour, not $0. The page shows "N chats had no cost data" under the list. Once the
chat reports a real total, its unknown hours stop.

## The spend warning

Settings › Notifications › Spend warning, one card per host, saved in that daemon's config under
`agents.spendWarning`: on/off, the amount in dollars (default $5), the window in minutes or hours
(default 1 hour). The project menu (rail button, phone chip, sidebar ⋯) has "Mute spend warning",
which adds the project id to `mutedProjectIds` on each host of that project.

The tracker checks a chat each time its spend grows. It fires when the chat's spend in the rolling
window is more than the amount (strictly more). At most one warning per chat per window: `warnedAt`
is saved in `spend.json`, so a restart does not fire it again. A snoozed project still warns; mute
is the off switch.

The push reads `<chat>: $6.20 in 1 hour`, body `<project> › <chat> · about $1 a turn`, category
`spend_warning`. It follows the same delivery rule as other attention events: a push when no client
is active, an in-app notification otherwise. Its native buttons are Open and Pause it
(`packages/app/src/notification-open/source.native.ts`); both bring the app forward, since the pause
needs the host connection.

## Pause

Pause lives on the agent record as `pausedAt` (`agent.pause.set.request`). The chat finishes its
current turn; then:

- the queue does not drain,
- agent-to-agent messages are held in its inbox,
- schedules and other non-owner prompts fail with `AgentPausedError`,
- restart recovery does not resume it.

The sidebar row shows "Paused". The pause ends when the owner sends a message (typed, spoken, queue
add, queue send now, or `send_agent_message` with no source agent), or taps Resume in the chat's ⋯
menu. A script's `paseo send` has no source agent either, so it opens with `<system-agent-home>`
(`SCRIPT_MESSAGE` in `agent-manager.ts`): the daemon takes it the way it takes an agent's message, and
it waits. Resuming drains the queue and held messages as usual.

## Gating

Everything above is gated on `server_info.features.spend`. Older hosts: the Spend page says "Update
<host> to see its spend", the menu row and Pause item are hidden, and the settings card is absent.

## Check route

Unit tests: `packages/server/src/server/spend/ledger.test.ts` (deltas, resets, rollup, prune),
`tracker.test.ts` (window, one push per window, mute, restart), the paused chat case in
`agent/agent-messages/delivery.test.ts`, and `packages/app/src/spend/model.test.ts`.

End to end: `packages/app/e2e/browser/spend.spec.ts` creates mock chats with `mockTurnCostUsd` set,
so each turn reports $2.50 more, then checks the Spend page (Today, This week, drill into a project,
open a chat), the ⋯ menu row, the settings card, and Pause → "Paused" row → Resume, at 1280 wide and
at phone width (390×844). Screenshots land in `packages/app/test-results/`. The e2e harness runs
`packages/server/dist`, so run `npm run build:server` after a server change.

By hand: open the sidebar's Spend item; tap a project, then a chat. In a chat, open ⋯: the first row
reads "Spent today $X · this week $Y". To see the warning, set the amount to $0.01 and the window to
1 minute, send a message to a chat whose provider reports cost, and leave no client active.
