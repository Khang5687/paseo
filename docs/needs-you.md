# Needs you

Needs you is one page with every chat that waits on the user, on every host, and the cards to
answer them without opening each chat. It opens from the button above **All** on the project rail,
or the first chip in the phone's chip row. Route: `/needs-you`
(`packages/app/src/needs-you/needs-you-screen.tsx`).

## What waits

A chat waits when its sidebar row is `needs_input`, the signature-color status (purple by default): a pending permission or
question box, open ❓ questions ([docs/questions.md](questions.md)), a to-do that names a command
for you to run ([docs/owner-todos.md](owner-todos.md)), or a reply that asks something. The page asks
`deriveEffectiveWorkspaceStatus` (`packages/app/src/workspace-status/index.ts`), as the sidebar row, the
project's mark and count, the board, the dock badge and the browser tab's icon do. One case differs: a chat that failed with questions or commands
still open keeps its red dot, and waits here all the same.

- A chat's own open question wins over the host's word for its row. The two travel apart, and the
  row's word can be late. The host names who asks (`askedBy`): the chats, and whether a terminal does,
  whose question shows in no chat. Once the app has seen each named chat answered, that
  `needs_input` counts no more (`markAnsweredAsks`), until the host says something else about who
  asks. The app goes by the names and not by the chats it would count itself: the host also counts a
  subagent whose parent is gone, and chats the app has not loaded. A host that names nobody keeps
  its word.
- Hidden (`background`) and archiving workspaces are left out.
- The longest waiting chat comes first, by the host's `statusEnteredAt`, or by when the chat asked
  while only the chat says so. A host that sends no time sorts last.
- The chat you are answering keeps its place, and stays listed when its agent goes back to work.
  You are answering it while the cursor is in one of its fields or a card holds words you have not
  sent (`holdPlaces` and `useAnswerableChats`). It leaves once you send or empty the card. The
  count does not include it while its agent works.
- "Nothing is waiting" shows only when every connected host has sent its chats. Before that the
  page says it is loading. A host that is away is named in a gray line, since its chats may be
  missing. Notes, Schedules and the [board](control-board.md#a-host-that-is-away) name it the same
  way (`HostsAwayLine`), and none of them says "none" while a host is away. A host is away once its
  first try since the app opened has ended, also while the app keeps trying (`hostReach`). One that
  drops counts as here for two more seconds: a phone closes its connection in the background, and
  the line would come and go on every return, moving what is under his thumb (`useHostReaches`).
  Every page reads the same clock, which stands still in the background (`hosts/dropped-hosts.ts`).
- Open chat goes to the agent that asks, since a chat can hold several (`openChatInput`), at the end
  of its chat: the one the sidebar row's mark stands for (`listAskers`), so the two never
  disagree, else the one whose question or permission box is on the card. A notification does the
  same, and so does the asking chat's name on a sidebar row; the rest of the row opens a chat where
  he was reading it (`packages/app/src/navigation/open-latest.ts`).
- Back from that chat returns here, where he left the page ([docs/back-forward.md](back-forward.md)).
- Each chat shows every card its agents have: one `QuestionCard` per open ❓ question, and the same
  `PermissionRequestCard` the chat draws for each pending box. A chat with no card, one whose reply
  just ends in a question, says so and offers **Open chat**.
- A chat with two or more picks has **All picks** in its head: it answers that chat's cards and sends
  nothing ([docs/questions.md](questions.md#the-questions-bar)). There is none for the whole page.
- A chat the owner put on hold is not listed and does not count, whatever it asks. Its questions and
  to-dos stay in the chat and count again after Resume ([docs/pause.md](pause.md)).
- Questions an agent put on hold are not cards and do not make a chat wait. Each chat that holds
  some gets one gray line at the bottom, "On hold: project › chat · 3 · reason", that opens the
  chat (`listHeldQuestionChats`; [docs/questions.md](questions.md#questions-on-hold)).
- A chat waiting on command to-dos says "Waiting on you: " and what the command does in its section;
  you run it from "Your to-dos", under the questions, which lists your own items from the end of
  every chat with Run, Skip and Done. The ones no reply has listed for 7 days fold into "Older"
  ([Old asks](owner-todos.md#old-asks)). A to-do with a command counts in the number like a question;
  one without never does ([docs/owner-todos.md](owner-todos.md)).

On a phone the page opens with the first three chats and builds the rest right after they are drawn
(`useFirstPage`), so a long list opens as fast as a short one.

`listNeedsYouChats` in `packages/app/src/needs-you/model.ts` builds the list; it is pure, and
`model.test.ts` pins the order and the per-chat cards.

## Which chat a sidebar row's mark stands for

A row's purple or teal mark stands for any chat of its workspace, also a closed one behind the chat
on screen. When the chat on screen is not the one, the row's second line starts with the name:
"Tutorial helper asks you", or "has a command for you". The longest waiting chat is named, and
"+1" counts the others. The words are in the text color, since the purple and the teal are too faint
to read on a selected row. One tap on the words or on the mark opens that chat at its end; a tap on the
rest of the row opens the workspace as before.

- `findAskingChat` (`packages/app/src/workspace-status/asking-chats.ts`) picks the chat. It names
  none when a chat on screen asks, or when the workspace holds one chat: the row says it already.
  A workspace that is not open has no chat on screen, so with several chats the name always shows.
  A chat with a permission box comes first: the box stops the agent, and it has no time to sort by.
- Beside a question a waiting command is not named, since the mark is the question's. An agent that
  asks in a terminal is not named either: it is no chat, and the terminal's own tab has the mark.
- A chat's tab follows the same rule as the row (`selectAgentBucketInput`), so the two always show
  the same mark, also while the chat is closed. A subagent asks its parent: its question marks
  neither, unless the host names it.
- Every other place that shows a workspace's mark reads `useWorkspaceDotBucket`: the command palette,
  the workspace switcher, the Watch column. "Next for you" and the status list's Needs you group are
  teal only while nothing in them asks a question. The Needs you count and the board keep the needs-you
  color, as they stand for the whole list.
- The mark's touch target is the row's full height. The words' target is the second line only: a tap
  on the title above must keep opening the workspace.

## One Send for many chats

The footer's Send goes to every chat at once. Each agent with at least one answered card gets one
message with only its own answer lines, the same message the composer's questions bar sends
(`sendQuestionAnswers` in `packages/app/src/questions/send-answers.ts`). Skipped cards stay open
on the page and in the chat. A chat that fails keeps its answers and the others still go. A tap and a
hold do in each chat what they do on its message box's Send
([docs/questions.md](questions.md#a-tap-and-a-hold-on-send)); the toast says how many wait in a queue.
The send
lives in `packages/app/src/needs-you/send-every-chat.ts`, shared with the
[control board](control-board.md).

Copy answers, left of Send, copies those lines without sending: each chat's lines under a header line with the chat's heading on the page (`project › chat`), in page order, a blank line between chats (`buildCopyAnswersText`). Questions stay open. Details in [docs/questions.md](questions.md#the-questions-bar).

Half answers are the questions bar's: they save as you type and reach every device. A pick or
finished words on the phone count on the desktop page too; words you left half-typed show there as
a draft that Send skips ([docs/questions.md](questions.md#the-questions-bar)). A question whose
answer stands in its chat's message box is one line with Show here, and Send leaves it to the box
([docs/questions.md](questions.md#to-message-box)).

Permission boxes answer on their own buttons, at once, as in the chat.

## A quick second press

A card that leaves or folds brings the next one up under the finger, and the second tap of a double
tap would answer that one. `MovedPressGuard` (`packages/app/src/components/ui/moved-press-guard/`)
wraps this page, the Watch column and the questions box's panel. When the thing you pressed leaves or
moves, a press in that same place does nothing for 400 ms, and each such press starts the 400 ms
again. Scrolling, every other place and the same button work at once.

- It watches the one view you pressed last, not the cards, so a plugin's own cards need nothing.
  Two cases get past it: a plugin that draws the next item in the same view without a `key`, which
  is the same button to the page, and on iOS and Android a button of `react-native-gesture-handler`,
  which takes its touches before React Native does.
- On iOS and Android it knows the innermost view under the finger, not the button around it: a button
  that swaps its icon on a tap ignores a second quick tap on that icon. A text field takes the cursor
  without asking, so an ignored tap on one still opens the keyboard.
- The list does not keep its gap open until the finger is up: between two taps no finger is down.
- A pressed card can leave late, when its host answers. It looks for 5 seconds.
- The wrapper needs the flex values of the scroll view in it. A sheet measures a body that stops
  short as one with a fixed height, and Send then ends below the edge.

## The number

The rail button and the phone chip carry a count in the signature color (purple by default), the color of a chat asking you. It counts
waiting chats plus what plugins count (`addNeedsYouItem`, see
[docs/plugins.md](plugins.md#contribute-needs-you-items)); the Tasks plugin adds late and
due-today tasks. `useNeedsYouCount` selects a number from the session store, so streaming in
other chats does not redraw the rail.

Plugins can also put a row at the top of the page that opens their own screen (`addNeedsYouLink`),
such as a list of planned messages. It waits on nobody: it does not count, and the page still says
that nothing waits. The watch column leaves it out.

## Peek from the rail

A project with a waiting chat answers from the strip without leaving the open chat. On the
desktop, rest the pointer on its rail icon: a hover card replaces the name tooltip. On the phone,
hold its chip: the chip's sheet shows the peek above its menu rows. The peek shows the project's
oldest waiting chat and its first question, with the pick as one button that sends at once, with
the words you typed behind it, a field for your own words with Send, Open chat, and "N more waiting" to this page
(`packages/app/src/needs-you/project-peek.tsx`). A chat waiting on a permission box shows the box;
one that asks only in prose says to open the chat.

The peek sends one answer line, the same line Send writes here, so the question closes on the
host as usual. It filters `useNeedsYouChats` by the project's hosts and mounts only while open,
so the rail itself reads only the status counts it already had.

The rail and the chip show the peek only while the project waits, and sending ends the wait. So
from the first send until it closes, the peek keeps the chat it is answering and holds its own
gate open through `onHoldChange`; without that the hover card turns back into the tooltip
mid-send and "Sent" never shows.

## Watch column

On a window of 1700 px and up, a 420 px column at the right edge keeps Needs you open beside the
chat you are reading (`packages/app/src/needs-you/watch-column/`). The waiting chats and their
cards are on top, and every working chat is under them. Width decides, not the pointer, so a big
tablet or a browser window gets it too.

- It has no state of its own. The cards, half answers and Send are the ones on this page
  (`chat-cards.tsx`), so an answer started in the column is there on the page and on the phone.
- The chat you are reading is one line, since its questions are already in view. Send covers the
  cards the column shows, never the open chat's half answers.
- Of your to-dos it lists only the ones with a command that a listed chat waits on, and
  [old](owner-todos.md#old-asks) ones with a command in the closed group. Plain to-dos,
  plugin items and questions on hold stay on the page; the header's inbox button opens it.
- A card's title opens that chat in the middle, and so does a row under Working.
- Close hides it on this device until you press **Show beside chats** at the top of this page.
  That button shows only while the column is closed and the window is wide enough.
- It shows beside a chat and on New workspace. It hides in focus mode, on every other page, and
  while the sidebar and the Explorer leave the chat under 640 px. Hidden means unmounted: nothing
  subscribes.

The shell solver does not know the column. `WatchColumnProvider` hands it a window 420 px
narrower, so the chat, the tab rail and the Explorer size themselves as in a smaller window.
Anything under it that reads `useViewportSnapshot()` gets the narrower width too.

## Check it again

`packages/app/e2e/browser/needs-you.spec.ts` seeds two mock chats that each end with ❓ questions,
opens Needs you by tapping, answers one card in each chat, sends once, and checks each chat got
only its own line while the skipped card stays. It runs at desktop width and at 390×844, tapping
the chip. Screenshots land in `test-results/`.

`packages/app/e2e/browser/owner-todos.spec.ts` checks the number shows 1 for a chat whose only
waiting item is a command to-do, and that a clean Run removes the row and drops the number.

`packages/app/e2e/browser/who-asks.spec.ts` puts an asking chat behind the open one, in one
workspace: at desktop width it reads the name on the row and the mark on the tab, and clicks the
name; at 360×792 it does the same for a waiting command, and taps the mark.

`packages/app/e2e/browser/project-peek.spec.ts` hovers a waiting project's rail icon and clicks
the pick, then at 390×844 holds the chip and sends typed words; both check the open chat stayed
put and the waiting chat got the answer line.

`packages/app/e2e/browser/watch-column.spec.ts` opens one waiting chat at 1920×1080, answers
another from the column, and checks the card goes and the open chat stays. It closes the column,
reloads, brings it back from this page, and checks a 1440×900 window has none.
