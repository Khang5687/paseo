# Save before archive

When you archive a workspace whose chat still lists open work, the archive asks first: save it, or
archive now. Saving keeps what only the chat knows (the owner's answers, lessons, open work) in
files, then archives the workspace. A chat archived without it loses decisions and to-dos that lived
only in its replies.

A main agent (label `role=main`) with open work is handed over instead: another chat takes its open
questions, timers, promises and subagents first, and the archive waits until it has them all
([The handover](#the-handover)).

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
- For a main agent the host also runs `agent-home handover check <id> --json`, about 2 seconds, no
  model. `open: true` lists what the check found instead of the reply's lines. `open: false`, or an
  agent-home without `handover`, leaves the reply rule above. A check that fails still asks, and
  says why no taker is suggested.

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

For a main agent with open work the box shows its first 5 items and adds "Who takes over?": the
suggested chats, the first one picked, then "A fresh chat" and "Another chat…". The main button
reads "Hand over, then archive". A suggestion that could not take over (the list below) is not
offered. A main agent on hold gets one more line: handing over wakes it and its subagents first.

"Another chat…" turns the box into a page of the same sheet (`taker-page.tsx`; never a second sheet
over it): every top chat of the host by project, the leaving chat's own project first, with one
search over title, workspace and project. A pasted agent id, its first 8 characters or more, or a
`paseo://` link finds that chat, archived and background ones by asking the host. When no chat fits,
one line says why. The chat you pick gets a row of its own in the box, above "Another chat…".

These cannot take over. The list shows them greyed with the reason, or says it for a pasted id, and
the host refuses them before it saves or wakes anything:

- a subagent (only a pasted id finds one), a chat that is taking over another right now, or one with
  a role label other than `main` and `manager`. A plain chat with no role may: the handover makes it
  a main agent.
- a chat on hold or paused, or hidden from agents, which agent-home cannot see.
- an archived chat, one on another host, or one this press or a running save or archive closes.

agent-home refuses the same chats (`refuseTaker` in its `libexec/handover.ts`), but only once the
other chats are saved. Keep `takerProblem` in `service.ts` and `taker-chats.ts` in step with it. Only
agent-home knows a handover somebody started outside Paseo: a chat in the middle of one is refused
there, and the row reads "Not handed over" with the reason.

Archiving several selected workspaces asks once. The box lists the open work of every selected
chat. Save hands the open ones to their hosts as one press and archives the clean ones at once,
with the usual Undo toast. Archive all now archives every one. While part of the list is below the
sheet's edge, its bottom fades out (`showsMoreBelow` of `AdaptiveModalSheet`), so a second main agent
is not archived unseen.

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
   One on hold is resumed right before that message, since a held chat takes none, and stays awake
   when the save fails.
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

## The handover

agent-home does the handover (`~/git/agent-home/briefs/main-agent-handover.md` is the contract); the
host starts it, watches it and archives (`save-before-archive/handover.ts`). For one workspace:

1. **Save the others.** The workspace's other top chats go through the save above. One that is not
   saved stops here: nothing is handed over.
2. **Hand over.** `agent-home handover start <id> --to <chat id>|fresh --no-archive --json`, then
   `handover status` every 5 seconds. The row shows "Handing over…". Handovers run one at a time on a
   host, whatever number you select. A chat on hold is resumed right before its own turn
   ([Pause and On hold](pause.md)): agent-home wakes it for what only it knows, and a held chat takes
   no messages. Until then it stays on hold, also when the save in step 1 fails. Only `done` goes on. `failed`, `none`, a status that cannot be
   read for a minute, or 60 minutes without an end keeps the workspace; the last two also run
   `handover cancel`.
3. **Check the subagents.** Paseo archives a chat's children with it, so a chat that still has a live
   subagent, in any workspace, is not archived.
4. **Archive.** Moved subagents get the taker as parent but still live in the old workspace, and
   archiving a workspace archives every chat in it. While any chat is left that was neither saved nor
   handed over, the host archives the old chat alone. The row reads "Handed over" and names who still
   works there. When the last of them closes, the host archives the workspace, without force: a dirty
   worktree keeps the row, with the reason.

A handover that stopped shows "Not handed over", and every app that saw it running toasts the reason.
Archive then opens the box again, so you can pick another chat or Archive now. A chat that was on
hold stays open and awake after a failed handover: put it on hold again if you want that. After a failed save it
archives at once.

The records are in `$PASEO_HOME/archive-handovers.json`. After a daemon restart the host asks
`handover status` and goes on; a press whose handover had not begun is marked failed.

`archiveSave.status` on the wire stays `saving` or `failed`, because an older app cannot parse a new
value. `archiveSave.handover` tells a handover apart from a save. An older app shows "Saving…" and
"Not saved" for it, and saves a main agent the old way.

The reader and fallback texts are copies of the skill's "Reader message" and "Fallback" blocks
(`save-before-archive/retire.ts`). Change both together. Never make the daemon send a chat the old
`Chat retire (a job from` wake: agent-home's claim-check hook blocks that text.

The marks of a save live in the daemon's memory. A daemon restart drops them: a save in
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
6. For a handover, give the chat the label `role=main` and tap Archive. Pick who takes over, tap Hand
   over, then archive, and watch the row go from "Handing over…" to archived or "Handed over".
7. In that box tap "Another chat…". Search a chat of another project by name, then paste its id. Pick
   it: the box is back at "Who takes over?" with that chat picked.

Without a real agent-home, point `PASEO_AGENT_HOME_BIN` at a script that prints `sure` or
`needs-reader: ...` for `retire check` and JSON for `handover check|start|status`; the e2e spec does
that. Never try a handover on a chat somebody uses: it wakes the chat and moves its subagents.

Tests: `packages/server/src/server/save-before-archive/*.test.ts`,
`packages/app/src/sidebar-selection/internal/archive-selected.test.ts`,
`packages/app/src/workspace/save-before-archive/internal/taker-chats.test.ts` and
`packages/app/e2e/browser/save-before-archive.spec.ts`.
