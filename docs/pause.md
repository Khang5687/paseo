# Pause and On hold

Pause stops one chat after its turn. On hold is the same button on a main agent (label `role=main`):
its subagents stop with it, and it asks the owner for nothing until he wakes it. There is one item in
the chat menu, never both.

Code: `packages/server/src/server/agent/chat-pause.ts` (who pauses with whom),
`packages/app/src/spend/chat-spend-menu-items.tsx` (the menu item). Fork-only.

## The two fields

| Field      | Meaning                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| `pausedAt` | The chat is paused since then. Every rule about starting work reads this one.                                 |
| `pausedBy` | The main agent whose hold paused it: its own id, or the one above it. Every "stay quiet" rule reads this one. |

A chat paused on its own has `pausedAt` only. Both sit on the agent record, so a restart keeps them.
Labels never change.

## What stops

The chat finishes its current turn; then:

- the queue does not drain, and messages from other agents wait in it,
- due schedules are skipped (see [Timers](#timers)); any other non-owner prompt fails with
  `AgentPausedError`,
- restart recovery does not resume it.

The pause ends when the owner sends a message (typed, spoken, queue add, queue send now, a provider
switch, or `send_agent_message` with no source agent), or taps Resume. Then the queue drains. A
script's `paseo send` has no source agent either, so it opens with `<system-agent-home>`
(`SCRIPT_MESSAGE` in `agent-manager.ts`): the daemon takes it the way it takes an agent's message,
and it waits.

## Which subagents a hold takes

- Every subagent under the main agent, at any depth, found by its parent label. One that is already
  paused stays as it is, and the walk goes on below it.
- A subagent a held chat starts in its last turn. It is held before its first message goes out; that
  message waits in its queue.
- Resume, or a message to the main agent, wakes the chats whose `pausedBy` names it. A message to one
  held subagent wakes that one.
- A chat the owner starts himself is never held at birth, even with a parent label.
- Archiving the held main agent wakes the chats that carry its mark and stay open, such as a subagent
  that moved to another chat. Nothing else would wake them. One archived together with it keeps the
  mark, so Undo brings the whole hold back.
- [Handing over](save-before-archive.md#the-handover) a held main agent resumes it first.

The cascade runs after the main agent's own change is saved, so a subagent that is slow to start
delays nobody. Each step reads the main agent again: a Resume that overtakes a hold wins.

**Other hosts are not reached.** A host that sleeps through the Resume would leave its subagents
stopped with nothing to wake them. The toast after On hold says so when the chat has subagents
elsewhere. Scheduled agents that a chat created with a "new agent" schedule carry no link to the chat,
so they go on too.

## What goes quiet

While `pausedBy` is set:

- no push and no in-app alert: not for a finish, an error, a permission prompt, a script job's end or
  the spend warning. A timed note the owner set himself still fires.
- the wire snapshot reports no unread mark. The record keeps it, so it is back after Resume.
- open questions, commands to run and permission prompts leave the needs-you count, the Needs you
  page, the row's dot and voice. The chat itself still shows them (`onHold` in
  `packages/protocol/src/agent-state-bucket.ts`, `askingAgentIds` in
  `packages/app/src/needs-you/model.ts`).

## Timers

A run that falls due while its chat is paused leaves no run record and uses up no count. A repeating
schedule plans its next time. A one-time one (`maxRuns: 1`) keeps its slot and runs once after the
pause, when the turn that woke the chat has ended, even if it expired in the meantime. "Run now" on a
paused chat still fails and says why.

## In the app

The menu item reads On hold on a main agent and Pause after this turn on every other chat; both turn
into Resume. The sidebar row reads On hold or Paused, and drops the next run time.

`server_info.features.spend` gates the item. `server_info.features.chatHold` gates the On hold words:
an older host pauses that one chat only, so its main agents still read Pause after this turn.

## Check route

Tests: `packages/server/src/server/daemon-e2e/chat-hold.e2e.test.ts` (the tree, one paused before,
restart, one subagent woken, a subagent started in the last turn, silence, an archive and its Undo),
`agent/chat-pause.test.ts` (a chat archived while its wake waits),
`schedule/service.test.ts` ("while its chat is paused"), the paused chat case in
`agent/agent-messages/delivery.test.ts`, `packages/app/src/needs-you/model.test.ts`,
`packages/app/src/utils/workspace-agent-activity.test.ts`.

In the browser: `packages/app/e2e/browser/on-hold.spec.ts` puts a main agent with an open question and
a subagent on hold at 390 and 1440 wide, in light and dark, then resumes it. The pictures land in
`packages/app/test-results/`. The harness runs `packages/server/dist`, so run `npm run build:server`
after a server change.

By hand: open a main agent's ⋯ menu and tap On hold. Its row says On hold, the purple count drops, and
its subagents stop after their turns. Send it a message: all of them wake.
