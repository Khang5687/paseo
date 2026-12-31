# Your to-dos

Your to-dos is the part of [Needs you](needs-you.md) that lists the things only you can do, from
the end of every chat, on every host. It sits under the questions and above the held-question
lines. Each row has the item, the chat it came from (`project › chat`), a Run button for each
command the item names, Skip when it names one, and Done. The buttons go under the text where they
do not fit beside it.

A to-do that names a C-number command (it has a Run button) waits on you like an open ❓ question:
its chat turns `needs_input` and adds to the Needs you count until a Run ends with exit 0, you tap
Skip or Done, or it gets [old](#old-asks). Its dot takes the command colour (teal by default), not
the question purple, when commands are all it waits on: the host marks the workspace `commandsOnly`
(see the Dot colors part of [design.md](design.md)). A to-do with no command never makes a chat
wait; it shows only in the section header's number ("Your to-dos · 3"). The section is hidden when
it is empty.

The host decides the wait, in the same place it counts open questions: `deriveAgentStateBucket`
takes `waitingCommandCount` (`countWaitingCommandTodos` in
`packages/protocol/src/owner-todo-commands.ts`), and `workspace-directory.ts` feeds it from each
chat's `ownerTodos`. The sidebar dot, the Needs you count, Needs you and the rail peek all read the
status that produces, so they never disagree. Like questions, a running turn shows as running, and
a hidden (`background`) chat never waits.

## In the chat

A chat with a waiting command to-do says so above its composer, next to the questions bar:
"Waiting on you: install the updated broker", with "+2 more" for the commands after it, and the
command-colour mark. A command with no title goes by its C-number. Tapping it opens the same rows
as Your to-dos, without the chat name: Run for each command, Skip and Done, acting the same way.
Here the buttons always stand under the words, so a long title gets the panel's full width.
When the last one is ticked off, the line goes with the command dot. Plain to-dos never make a chat
wait, so they stay off this line. With open ❓ questions too, the questions pill comes first.
The line reads the same rule the host uses for the wait (`waitingCommandTodos` in
`packages/protocol/src/owner-todo-commands.ts`), so the line and the dot never disagree.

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
one. Run opens the same Run card the chat's Run button opens, on the host and folder the block's
`host=`/`cwd=` names, or the chat's own folder.

## What a command is for

A row leads with what the command does, because a C-number means nothing to you. The host keeps the
words after `C19:` (in the inline form, the words after the code) as `title` on the to-do's command,
Markdown removed and cut at a word before 200 characters.

- **One command:** the title is the main text. Below it, small: "C19 · Runs on omen", with "needs
  your password" when `sudo` is a command word in it. The item's own sentence follows, as small,
  only when it adds something to the title, such as a condition ("run C7 when the iPad is next to
  you"). A sentence that is "run C7" with its reason, or with where the command was written, stays
  out; it is in the chat's reply. In doubt it shows, because a hidden step is worse than a repeat.
- **One command and another job:** "send the email, and run C21 to delete the copy" reads as two
  jobs. "Send the email" leads, with Skip and Done, and the command stands under it as a step with
  its own Run. When the words around the command say more than its title, the whole sentence leads.
- **Several commands:** the item's sentence, then each command as a numbered step with its own
  title, machine and Run. Only the first step not yet run has the strong button. A step whose
  command ended with exit 0 shows a tick (`ranAt`).
- **The title is cleaned the same way on every screen:** it starts with a capital, except after
  "Waiting on you:" and for a name or a file ("iPad"). A bracket at its end that only says sudo or a
  password goes, when the small line says it already. A title that was only that bracket counts as no
  words.
- **Run is the one strong button.** Skip and Done are quiet, and at the same height.
- **The agent gave no words:** the row says "The agent did not say what this does". Open chat is
  the strong button and Run a quiet one. In the chat's own panel it is Show command, which opens
  the command to read.

An empty `title` means the agent said nothing; no `title` at all means the host, or the ask, is
older than titles. The second shows the C-number and no complaint, since the agent may well have
said it.

`packages/app/src/needs-you/command-steps.ts` holds the shared reading of a to-do's commands (title,
password, ran, current step, what the sentence adds), for any screen that lists them. Its word lists
are English and Vietnamese; a sentence in another language shows in full.

## Old asks

A to-do that no reply of its chat has listed for 7 days is old (owner decision Q643). An old command
can be wrong by now, so it stops asking: no dot, no Needs you count, no line above the composer, and
never the board's first card. Nothing is deleted. It sits in a closed group, "Older (12)", at the
bottom of Your to-dos, the Watch column and the project page's list. Open the group and the row says
"9 days old", with Run, Skip and Done as before. The section's own number leaves old ones out.

- The time runs from `lastListedAt`, which each reply that lists the item moves. A to-do stored
  before that field existed counts from `listedAt`.
- A reply that lists it again brings it back up, with its place from the first `listedAt`.
- The host decides and stores `old` on the to-do (`foldOldTodos` in `owner-todos.ts`,
  `owner-todo-fold.ts`): at startup and every 10 minutes, so it can come up to 10 minutes late. The
  flag reaches every device in the agent snapshot like Done does. The app never compares dates to
  decide, because two devices with different clocks would disagree. It uses its own clock only for
  the "9 days old" words.
- `waitingCommandTodos` leaves old ones out, so the dot, the count and the line follow by themselves.
- The Watch column lists an old one only when it names a command, and only from a chat that is not
  the open one, the same as its other to-dos. The chat's own panel shows none.
- Open ❓ questions never get old.

A screen that lists to-dos splits them with `splitOldTodos` (`packages/app/src/needs-you/model.ts`).

## Skip

Skip is for a command you will not run. It opens "Skip C19?" inside the row: the agent's reasons as
buttons, a line for your own words, and Skip. A reason button sends at once; an empty line sends no
reason. Escape, or Skip in the row again, closes it.

`agent.todo.skip.request` takes the [Done](#done) path on the chat's host, so the item goes on every
device, the chat stops waiting, and a later reply that lists it again does not bring it back.

An item with another job keeps that job. After Skip on "send the email, and run C21" the row reads
"Send the email", with "Skipped C21" small under it, until Done or a Skip of its own, which asks
"Skip this to-do?". The host moves the C-numbers from `commands` to `skipped` on the to-do, so an
app that does not know `skipped` shows a plain to-do.

Only the message differs from Done, so the agent never reads a skip as done:

- `skipped C19: <reason>`
- `skipped C19, no reason given`
- `skipped C19, C20: <reason>` for an item that names several. One skip leaves out all that have not
  run.
- `skipped "send the email": <reason>` for the job that was left.

A reason may name an open question ("you said no to Q12"), and a reason button holds the agent's
words, not yours. So these messages never answer a ❓ question, unlike everything else you send.

The agent offers reasons with a line right under the command's block:

```
Skip C19 if: you pick option 1; the form is already sent
```

Reasons split on `;`. The first 4 count. One over 80 characters gets no button, because half a
reason can say something else. A line for another C-number, or lower in the reply, counts for
nothing. The line stays in the chat as plain text, and the reasons travel on the command as
`skipReasons`.

The button shows only on a host with `features.ownerTodoSkip`. A to-do that never named a command
has no Skip.

## Done

Done calls `agent.todo.done.request` on the chat's host. The daemon drops the item from the chat's
list, remembers its words as done, and queues the user message `done: <item text>` in the chat, so
the agent knows. Every device gets the new list through the agent snapshot, so the row goes away
everywhere. A later reply that still lists the same words (case and punctuation ignored) does not
bring it back. The chat remembers the last 200 done items. Done is how you tick off a command you
ran somewhere else.

## A Run ticks it off

When a Run card sees its command end, the app that watched it calls `agent.todo.ran.request` on
the chat's host with the to-do, the C-number, the exit code and the run's nonce
(`packages/app/src/needs-you/todo-runs.ts`). It counts from the to-do row's Run and from the chat's
own Run button on the same block: the app matches the shell text the card ran against the to-do's
commands. A command you edited in the card before running matches nothing.

- Exit 0 ticks the command off (`ranAt`). When every command the item names has ended with 0, the
  item takes the Done path: it leaves the list on every device and stays done. A later reply that
  lists the item with the same command keeps its tick.
- An item with a job beside its command ("send the email, and run C21", "run C19, then restart the
  phone") stays until Done, with the command ticked. The chat stops waiting, as with any to-do that
  names no command. `hasJobBesideRun` in `packages/protocol/src/owner-todo-commands.ts` decides it.
  "Run C5, then I publish the site" holds no second job for you, so a clean run ends it.
- Any other code keeps the item and stores the run on it as `lastRun` (label, exit code, nonce,
  time); the row shows "C19 ran, exit 1" in red. A rerun that ends with 0 ticks it off.
- The host ignores a second report with the same nonce, so two devices watching one run leave one
  result.

The exit code comes from the Run card, which reads the status line the run prints into its
terminal. The device that started the run reports it, whichever host the command ran on; a run
whose card is never on screen again before the terminal closes is not reported, and you tick it off
with Done.

The app gates the whole section on `server_info.features.ownerTodos`, and the command wait, the
`lastRun` line and the run report on `features.ownerTodoCommands`. A host without the second keeps
command to-dos quiet, as before.

## What the chat gets

Nothing when the run ends (owner decisions Q606, Q607): a message then would start a turn you did
not ask for. The result waits in the composer as a chip, `C19 · exit 0 · output ▸`, red when the
exit code is not 0, and goes with your next message from any device.

A to-do's run puts its chip there by itself. A finished Run card of any other command does it when
you tap "Send output to agent" (`agent.run_result.add.request`, `features.runResultAdd`). The button
then reads "Added to your message" and rests while the chip waits, on every device. Remove the chip
or send the message, and it is back. The card's own chat gets the chip, whichever chat has focus.

- The results live on the chat's host as the agent snapshot's `runResults`, like `ownerTodos`:
  persisted, and the same on every device. The newest 20 wait; older ones drop.
- Sending a message takes them all (`takeRunResults` in `agent-manager.ts`) and appends each one
  after your words, also when it switches the provider or waits in the queue. A send that fails
  puts them back. A message from another agent takes none.
- Editing a queued message puts its results back as chips on every device
  (`restoreRunResults` on `agent.queue.withdraw.request`). Cancelling it drops them with the
  message. An older host gives the text back with the results written out in it.
- ✕ calls `agent.run_result.drop.request`, which removes the chip on every device.
- Tapping a chip opens the output, the exit code and the log's place, as the agent will get them.
- When the full labels do not fit the composer's line, every chip shortens to `C19 · exit 0`, and
  to `C19` alone when there are too many for that (three on a phone).
- Waiting chips are enough to send: with nothing typed, Send and Enter work and the message is the
  results alone. While the agent works, Stop stays beside Send, because a chip can wait for hours.
  With a provider switch staged the message still needs words, because an older host would send
  an empty prompt.
- When two devices send the same chips with no words, the host refuses the second message.

Each result reads `ran C19, exit 0`, then the end of the output in a fence, then
`full log on <host>: <path>` (owner decision Q585), so the agent sees what happened without you
pasting it. The agent's context is why it is the end and not the whole output. When the chat never
gave the command a C-number, the agent would not know what ran, so the result opens with
`ran this command, exit 0:` and the whole command in a fence.

- The host finds the C-number by matching the command against the chat's replies, newest first. A
  command you edited in the card matches none.
- A command without a number goes by its program and first word on the chip and in the bubble:
  `/opt/scripts/type-login shop --code` is `type-login shop` (`runCommandLabel`). A long name is cut
  so the ending stays in view; the opened chip and the opened bubble show the whole command.
- A run you stopped says `stopped`, in a neutral colour, and never an exit code. The stored
  `exitCode` is then -1, because apps from before `stopped` need a number.
- The tail is the last 30 lines the Run card read, ANSI and control codes removed, at most 4 KB,
  cut from the front so the end stays whole. The chat's host trims and cleans it
  (`packages/server/src/server/todo-run-message.ts`), so a client cannot flood the chat.
- The full output goes to `$PASEO_HOME/command-runs/<name>-<nonce>.log` on the host the command
  ran on, which with a `host=` block is not the chat's host. Before reporting, the app asks that
  host for it (`terminal.run_log.save.request`, `features.commandRunLogs`); the host captures the
  run's terminal and writes the lines between the run's start and exit lines. The name ends in
  `.log` because agents' secret guard blocks `~/.paseo` except `*.log` files. Each host keeps the
  newest 50 logs. A host without the feature gives no log line; the tail still goes.
- Typed input is not echoed, so a password you typed is in neither the tail nor the log.
- A run that printed nothing gives the short line alone.
- In the sent bubble each result starts folded to `C19 · exit 0 · 30 lines` under your words; a tap
  opens it. The app finds the results at the end of the message by their exact shape
  (`splitTodoRunResults` in `packages/protocol/src/owner-todo-commands.ts`): it folds them only when
  writing them out again gives the same text, letter for letter. Change the shape and messages
  already in a history stop folding.
- The app shows chips only on a host with `features.runResultChips`. An older host sends each
  result as its own message when the run ends, which the bubble folds the same way. An older app
  on a new host shows no chips, and its next message still carries them. It shows a result with a
  written-out command as plain text. On a host without `features.runResultAdd`, "Send output to
  agent" pastes the command and its output into the text.

## Check it again

1. Start a dev daemon on its own home and port, with the mock provider:
   `PASEO_HOME=/tmp/paseo-todos-home PASEO_LISTEN=127.0.0.1:6768 PASEO_NODE_ENV=development npm run dev`.
2. Start a chat whose reply ends with a `Left to do` section holding a `You` bullet and a `C1:`
   line with a bash block. `packages/app/e2e/browser/owner-todos.spec.ts` seeds one through the mock
   provider.
3. The purple count on the button above **All** (or the first chip at phone width) shows 1: the
   item that names `C1`. Plain items add nothing.
   In the chat, the pill above the composer reads "Waiting on you: " and the words after `C1:`;
   tapping it shows the C1 row with Run and Done.
4. Open Needs you by tapping that button. The chat is listed with the same "Waiting on you: ..."
   line, and "Your to-dos · N" has one row per item, Run on the item that names `C1`.
5. Tap Run, then Run in the card. On exit 0 the row goes and the count drops. The chat gets no
   message; its composer shows the chip `C1 · exit 0 · output ▸`, on every device. Tap the chip:
   the output, `[exit 0]` and "Full log on <host>: <path>" show, and that file exists under
   `/tmp/paseo-todos-home/command-runs/`. A command that exits non-zero keeps its row with
   "C1 ran, exit N" and gives a red chip.
6. Type a message and send it. The chip goes, and the sent bubble shows your words and the folded
   line `C1 · exit 0 · 1 line`. Run again and tap ✕ on the chip instead: it goes on every device and
   the next message carries nothing.
   Then run a command with no C-number from its block in the chat, and tap "Send output to agent".
   The button reads "Added to your message" and the chip names the program. Tap Send with nothing
   typed: the bubble is the folded line alone, and opening it shows the whole command.
   `packages/app/e2e/browser/code-run.spec.ts` ("send output to agent") does this at 390×844 by tap,
   with a failed run, a stopped run, a second device and a second host, and saves
   `run-output-*.png` at 390, 820 and 1440 wide, light and dark.
7. Tap Done on another row: the toast says "Done on all your devices · chat told", the row goes,
   and the chat shows `done: <item>`.
8. Give a command a `Skip C2 if: a; b` line and list it. Tap Skip in its row, in the chat's panel,
   on Needs you and on the board: "Skip C2?" opens in the row with the buttons `a` and `b`. Tap `a`:
   the toast says "Skipped on all your devices · chat told", the row goes, and the chat shows
   `skipped C2: a`. Do it once more with your own words, and once with the line left empty.
   Then skip the command of "send the email, and run C3": the email stays, with "Skipped C3".

9. Give three commands, list them in one item ("make the token, then run C4, C5, C6"), and give a
   fourth with no words after its C-number. The item shows three steps with one strong Run; run the
   second step: it gets a tick and the item stays. The fourth says "The agent did not say what this
   does", with Show command in the chat and Open chat on Needs you.
10. Stop the daemon. In the chat's file under `/tmp/paseo-todos-home/agents/`, set `listedAt` and
    `lastListedAt` of each to-do 8 days back, then start it again. With no new message, the dot and
    the count go on every open device, and Needs you shows only "Older (N)". Open it: each row says
    "8 days old". Send a message whose reply lists one again: it comes back up, and so does its dot.

The spec runs at desktop width and at 390×844. The board's Skip is in `control-board.spec.ts`, and
the row's layout, its steps and Escape are in
`packages/app/src/needs-you/skip-todo.browser.test.tsx`. Screenshots land in `test-results/`.
