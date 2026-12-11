# Your to-dos

Your to-dos is the part of [Needs you](needs-you.md) that lists the things only you can do, from
the end of every chat, on every host. It sits under the questions and above the held-question
lines. Each row has the item, the chat it came from (`project › chat`), a Run button for each
command the item names, and Done.

To-dos never make a chat wait. They do not add to the purple count and never set `needs_input`;
the count shows only on the section header ("Your to-dos · 3"). The section is hidden when it is
empty.

## What counts as a to-do

The daemon reads the `Left to do` section at the end of a chat's turn-ending reply
(`packages/server/src/server/agent/owner-todos.ts`):

```
Left to do:
- **You:** answer Q277 to Q286 from the demo page;
- **You, from before:**
  - install the phone app by hand once;
  - run C19 (deletes the leftover folder);
- **Me:** start the build.
```

- A bullet whose label starts with "You" is yours. Each of its sub-bullets is one to-do; a bullet
  with no sub-bullets is one to-do. Deeper bullets join their parent item with "; ".
- Any other label (Me, Builder, a subagent's name) is not yours and is skipped.
- `Left to do:` followed by "nothing", "none" or "Nothing left." clears the list.
- The newest reply replaces the list. An item that stays keeps its first `listedAt`, so the oldest
  one stays first.
- A reply with no `Left to do` section leaves the list as it was. Agents answer side messages with
  one line ("Noted for the full report"); without this rule each of those would wipe the list.
- Hidden (`background`) agents are skipped, the same gate open ❓ questions use.

Archiving a workspace reads the same section with a wider rule, every item and not only yours, and
asks to save the chat first: [Save before archive](save-before-archive.md).

An item that names `C19` gets a Run button for the command the agent gave as `C19: what it does`
with a fenced block (or an inline `` `command` ``) right under it, in this reply or an earlier
one. An item naming several commands gets one button each, labelled `C19`, `C20`; with one it reads
"Run". Run opens the same Run card the chat's Run button opens, on the host and folder the block's
`host=`/`cwd=` names, or the chat's own folder.

## Done

Done calls `agent.todo.done.request` on the chat's host. The daemon drops the item from the chat's
list, remembers its words as done, and queues the user message `done: <item text>` in the chat, so
the agent knows. Every device gets the new list through the agent snapshot, so the row goes away
everywhere. A later reply that still lists the same words (case and punctuation ignored) does not
bring it back. The chat remembers the last 200 done items.

The app gates the whole section on `server_info.features.ownerTodos`; a host without it lists
nothing.

## Check it again

1. Start a dev daemon on its own home and port, with the mock provider:
   `PASEO_HOME=/tmp/paseo-todos-home PASEO_LISTEN=127.0.0.1:6768 PASEO_NODE_ENV=development npm run dev`.
2. Start a chat whose reply ends with a `Left to do` section holding a `You` bullet and a `C1:`
   line with a bash block. `packages/app/e2e/browser/owner-todos.spec.ts` seeds one through the mock
   provider.
3. Open Needs you by tapping the button above **All** (or the first chip at phone width).
   You should see "Your to-dos · N", one row per item, Run on the item that names `C1`.
4. Tap Run, then Run in the card: it shows the exit code. Tap Done: the toast says "Done on all
   your devices · chat told", the row goes, and the chat shows the user line `done: <item>`.

The spec runs at desktop width and at 390×844. Screenshots land in `test-results/`.
