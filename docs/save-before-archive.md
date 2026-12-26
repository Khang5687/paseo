# Save before archive

When you archive a workspace whose chat still lists open work, the archive asks first: save it, or
archive now. Saving keeps what only the chat knows (the owner's answers, lessons, open work) in
files, then archives the workspace. A chat archived without it loses decisions and to-dos that lived
only in its replies.

Saving never wakes a chat (owner Q307). Waking a quiet chat re-reads its whole history at full
price, about $1.20 for a 150k-token Opus chat. The host follows the agent-home chat-retire skill
(`~/git/agent-home/skills/chat-retire/SKILL.md`, steps 3-5): a free script check per chat, then one
cheap reader for the chats the check cannot clear.

## When it asks

The host reads the newest reply of each top chat in the workspace
(`packages/protocol/src/reply-sections.ts`, shared with the project page's "Now"). The rule is the one the
agent-home archive guard uses (`~/git/agent-home/hooks/archive-guard/lib.ts`); keep the two the
same.

- The items of the reply's last `Left to do` section count as open work. The section ends at a
  `Parked:` or `Board:` line, a heading, or a `---` rule. An item that only says "Nothing left",
  "none" or a dash is not work.
- A reply with `RETIRE <id>` and `Sure: yes` is already saved: no ask. `Sure: no` counts as open.
- Subagents of a chat in the same workspace are not listed. The save checks them too.

Nothing open: the archive asks as before.

The host offers the ask (`server_info.features.saveBeforeArchive`) only when it finds the
`agent-home` CLI at start: `PASEO_AGENT_HOME_BIN`, then `PATH`, then `$AGENT_HOME/bin`,
`~/.local/bin` and `~/git/agent-home/bin` (`save-before-archive/agent-home.ts`). A daemon run by
systemd may not have `~/.local/bin` on its `PATH`, hence the fixed places. A host without agent-home
(every upstream install) never asks. Installing it later needs a daemon restart.

## The box

One in-app sheet, on every platform (`packages/app/src/workspace/save-before-archive/`). The system
confirm dialog has two buttons; this needs three.

- **Save, then archive** (default): the host takes over. The row shows "Saving…".
- **Archive now**: today's archive. A dirty worktree, or running agents the archive would stop,
  still get their warning.
- **Cancel**: nothing happens.

Archiving several selected workspaces asks once. The box lists the open work of every selected
chat. Save hands the open ones to their hosts as one press and archives the clean ones at once,
with the usual Undo toast. Archive all now archives every one.

## The save

The host does the save, not the app, so it carries on while the phone sleeps
(`packages/server/src/server/save-before-archive/service.ts`). For one press:

1. **Check.** Every chat of every pressed workspace, subagents included, children before parents,
   gets `agent-home retire check <id>`. It runs no model and prints `sure` or
   `needs-reader: <why>`. The check asks this daemon for the chat, so it runs with the daemon's
   `PASEO_HOME`. A parent's "N open subagents" reason is dropped when it counts exactly its
   subagents in the same workspace: they are checked themselves and archived with it.
2. **Read.** All `needs-reader` chats of the press go to one reader: a hidden (internal) OMP chat on
   Haiku 5.5 with the skill's "Reader message". It runs `agent-home chat digest` per chat, saves
   with `agent-home decisions set ... --from-chat`, and prints one `RETIRE` block per chat. The host
   reads every reply of its turn, not only the last, and archives the reader when it is done.
3. **Fallback.** A chat whose check says `needs-reader: no transcript` is the only one ever woken:
   switched to Haiku 5.5, sent the skill's "Chat retire fallback" text, and switched back after its
   reply. At most 3 per press, and only on an OMP chat; any other no-transcript chat is not saved.
4. **Archive.** A workspace archives only when every chat in it is sure: the check said `sure`, or
   its block says `Sure: yes`, no question `still open`, and no subagent kept.

A save fails when the check fails (agent-home missing: "agent-home is not installed on this host,
so nothing was saved"), the reader cannot start or gives a chat no block, a block is not sure, a
fallback chat errors, stops at a permission box or replies without `RETIRE`, or the whole press
takes more than 10 minutes. A workspace that fails at the check costs no reader and wakes no chat.
The workspace then stays, its row shows "Not saved", and every app that saw it saving toasts the
reason. The row menu's Archive reads "Archive now" and archives without asking again.

All chats saved: the host archives the workspace without force, so a dirty worktree's folder is
left on disk instead of deleted. There is no Undo toast for it; restore it from Archived. A chat
with a dirty or unpushed worktree is not `sure` at the check, so in practice the reader decides it.

The reader and fallback texts are copies of the skill's "Reader message" and "Fallback" blocks
(`save-before-archive/retire.ts`). Change both together. Never make the daemon send a chat the old
`Chat retire (a job from` wake: agent-home's claim-check hook blocks that text.

The saving and failed marks live in the daemon's memory. A daemon restart drops them: a save in
flight stops, and a failed row goes back to a plain row. The reader's full text is in the daemon log
(`save_before_archive.reader_done`).

## Check it again

1. Start a dev daemon on its own home and port:
   `PASEO_HOME=/tmp/paseo-sba-home PASEO_LISTEN=127.0.0.1:6768 npm run dev`, then Web Metro with
   `npm run start:expo`, and open the web app at 390×844.
2. Make a chat whose last reply ends with a `Left to do:` section listing one item.
3. Tap the workspace's ⋯ › Archive. The box lists the item under the chat's name.
4. Tap Save, then archive. The row shows "Saving…". The chat gets no message. The daemon log shows
   the check, then `save_before_archive.reader_done` with the reader's `RETIRE` block; the row
   archives on `Sure: yes`, else turns "Not saved" with a toast saying why, and ⋯ reads
   "Archive now".
5. Select two workspaces, one clean and one with open work, and tap Archive. One box lists the
   open one; Save archives the clean one at once.

Without a real agent-home, point `PASEO_AGENT_HOME_BIN` at a script that prints `sure` or
`needs-reader: ...` for `retire check`; the e2e spec does that.

Tests: `packages/server/src/server/save-before-archive/*.test.ts`,
`packages/app/src/sidebar-selection/internal/archive-selected.test.ts` and
`packages/app/e2e/browser/save-before-archive.spec.ts`.
