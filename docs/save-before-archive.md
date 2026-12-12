# Save before archive

When you archive a workspace whose chat still lists open work, the archive asks first: save it, or
archive now. Saving sends the chat the chat-retire save prompt, waits for its `RETIRE` reply, and
archives the workspace only after that. A chat archived without it loses decisions and to-dos that
lived only in its replies.

## When it asks

The host reads the newest reply of each root chat in the workspace
(`packages/server/src/server/save-before-archive/open-work.ts`). The rule is the one the
agent-home archive guard uses (`~/git/agent-home/hooks/archive-guard/lib.ts`); keep the two the
same.

- The items of the reply's last `Left to do` section count as open work. The section ends at a
  `Parked:` or `Board:` line, a heading, or a `---` rule. An item that only says "Nothing left",
  "none" or a dash is not work.
- A reply with `RETIRE <id>` and `Sure: yes` is already saved: no ask. `Sure: no` counts as open.
- Subagents of a chat in the same workspace are not asked. Their parent's save prompt names them.

Nothing open: the archive asks as before. A host without `server_info.features.saveBeforeArchive`
never asks.

## The box

One in-app sheet, on every platform (`packages/app/src/workspace/save-before-archive/`). The system
confirm dialog has two buttons; this needs three.

- **Save, then archive** (default): the host takes over. The row shows "Saving…".
- **Archive now**: today's archive. A dirty worktree still gets its warning.
- **Cancel**: nothing happens.

Archiving several selected workspaces asks once. The box lists the open work of every selected
chat. Save hands the open ones to their hosts and archives the clean ones at once, with the usual
Undo toast. Archive all now archives every one.

## The save

The host does the save, not the app, so it carries on while the phone sleeps
(`packages/server/src/server/save-before-archive/service.ts`). It queues the save prompt in each
open chat, waits for the turn to end, and reads the reply.

A save fails when the chat errors, stops at a permission box, replies without `RETIRE`, says
`Sure: no`, or sends no `RETIRE` within 10 minutes. The workspace then stays, its row shows
"Not saved", and every app that saw it saving toasts the reason. The row menu's Archive reads
"Archive now" and archives without asking again.

All chats saved: the host archives the workspace without force, so a dirty worktree's folder is
left on disk instead of deleted. There is no Undo toast for it; restore it from Archived.

The save prompt is a copy of the chat-retire skill's "Send as is" text (`buildSavePrompt`). Change
both together.

The saving and failed marks live in the daemon's memory. A daemon restart drops them: a save in
flight stops, and a failed row goes back to a plain row.

## Check it again

1. Start a dev daemon on its own home and port:
   `PASEO_HOME=/tmp/paseo-sba-home PASEO_LISTEN=127.0.0.1:6768 npm run dev`, then Web Metro with
   `npm run start:expo`, and open the web app at 390×844.
2. Make a chat whose last reply ends with a `Left to do:` section listing one item.
3. Tap the workspace's ⋯ › Archive. The box lists the item under the chat's name.
4. Tap Save, then archive. The row shows "Saving…" and the chat gets the save prompt. A reply
   without `RETIRE` turns the row to "Not saved" with a toast saying why; ⋯ now reads "Archive now".
5. Select two workspaces, one clean and one with open work, and tap Archive. One box lists the
   open one; Save archives the clean one at once.

Unit tests: `packages/server/src/server/save-before-archive/*.test.ts` and
`packages/app/src/sidebar-selection/internal/archive-selected.test.ts`.
