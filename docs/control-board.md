# Control board

`/board` is a full-screen page for an iPad on the desk or a phone in the hand. It shows one waiting
chat at a time with everything that chat asks, the list of what else waits, works or finished, and
one SEND key that sends every answer you set. It shows the same chats as
[Needs you](needs-you.md) and answers through the same answer store, so the two pages always agree.

It has two layouts. [The wide board](#the-wide-board) is an iPad either way up and a Mac window: the
chats on the left, the chat you picked on the right with its answer box under it.
[The phone's board](#the-phones-board) is one page with the question first. `resolveBoardMode` in
`board-screen.tsx` picks: a compact window is a phone, and so is a window wider than high and under
500 px high.

Code: `packages/app/src/control-board/`. The route is `packages/app/src/app/board.tsx`.

The board keeps four promises; every part below follows them:

1. **One selection.** A chat picked anywhere on the board (a list, a project, the review, the
   street) is the one in focus everywhere on it. Nothing moves your pick by itself: a chat
   arriving or leaving never takes focus from the one you picked while it still waits.
2. **One truth.** The board reads the host's state, never its own copy. An answer set on the Mac,
   a chat read in another app, a to-do run elsewhere: the board changes with it.
3. **One way back.** Back from a chat, a log, the project page or New chat returns to the same
   round: the same chat in focus, the same list open, the same chat beside it, the same scroll
   place, your half-typed answers and replies. See [Keeping your place](#keeping-your-place).
4. **Works without graphics.** Lamps, LCD windows and keycaps are drawn with views and borders;
   no images, no 3D, nothing that needs a GPU.

## The wide board

Code: `wide/`. `board-wide.tsx` puts the two sides together, `model.ts` says what the lists and the
answer box hold, `layout.ts` has every size.

**On the left**, 336 px wide (268 px in a window of 900 px or less):

- **Head.** Back, the [plan limits](#plan-limits) as bars, Settings. A tap on the bars opens their
  names, percents and reset times under them, as wide as the list: the street's web view paints over
  the right side and would cut anything wider.
- **Three lamps** switch the one list under them: Needs you, Finished (READY, labelled "Done or failed"; failed chats first) and
  Working. Needs you counts the chats you are not done with, so an answered chat leaves the count
  while it waits for SEND, and it flashes on [a new ask](#the-new-ask-alert).
- **A row** has the chat, its project and host, how long, and one line: what it asks, which command
  is next, "2 of 6 answered", "Answered. Press Send", "Not sent", why it failed, or the first words
  of its last reply. Under the waiting chats Needs you lists the chats with a [to-do](#to-do) that
  hold nobody up, then the closed Older group.
- **Foot.** New chat and Big street, then the answers window and SEND. The window opens the
  [review](#answer-review).

**On the right**, from the top:

- **The street** on the upper edge (a quarter of the window, 150 to 320 px) with the chat's name on
  its lower edge: project, host, how long it waits, Changes, Full chat, Next chat. With no street the
  same row stands alone. While you type only the slice behind the name is left.
- **The chat itself**, the app's own conversation. It always follows the pick; there is no Open.
- **The answer box** (`answer-dock.tsx`), at most 64 % of the height. Its top row has a chip per ask
  and three small keys: Take all picks, Message, Read chat. The words scroll. The keys that answer
  stand under them and never scroll or leave the screen, whatever the length of the ask.

What the box shows:

| The chat                   | The box                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| asks questions             | one question at a time, Take pick and your own words; an answer goes to the next open one |
| is fully answered          | your answers with Change, and Next chat; on the last chat SEND                            |
| asks for an OK             | the command or the plan, and the agent's own choices; goes at once, not with SEND         |
| waits on commands          | [its steps](#act-where-the-wait-is) with Run, Skip, I did it myself                       |
| asks in its reply          | the chat's composer                                                                       |
| finished or failed         | the composer, Mark read, [Mark up](#mark-up-pad), and Try again for a failed one          |
| works, or waits on nothing | the composer                                                                              |

- **Message** puts the chat's composer in the box's place for a normal message; the ask stays open.
  **Read chat** folds the box to one line, so the chat has the height.
- **A choice in whole sentences** (over 40 letters, as some agents send) scrolls with the words. As a
  key it would be cut.
- **An old ask** has "Ask me again, fresh" beside Skip: it sends the agent a line that says so.
- **Next chat** walks the chats that still have something open. It moves from the head to the box
  when going on is what is left to do. Mark read goes to the next finished chat, then to one that
  waits.
- **SEND keeps the chat you are in.** The board shows the clock only when nothing waits: "Nothing
  needs you", with the street over the whole side.
- **Pages** (the review, a project, a script's log, the Mark-up pad) open in the chat's place with a
  Close key. The review has a hold key for the agent's pick on everything you left open.
- **The keyboard** takes its height from the right side only. The answer box then takes the room it
  needs and the chat gets the rest. The chat inside stays still (`KeyboardStillRegion`): on its own
  screen it rides up with the keyboard, and in a box that already shrank it would leave the box.

## The phone's board

- **Big area.** The chat in focus: its crumb, host, question lamps, how long it has waited, its
  permission boxes, its [commands](#act-where-the-wait-is), or the "asks in its reply" line with a
  lit Open chat.
  Then one card per open ❓ question: the agent's pick on a lit Take pick key, your own words
  and Set, or both. A pick you took reads Pick taken, in green; a tap takes it back. Set with an empty box puts the cursor in it. The box grows to four lines, then scrolls.
  An answered card folds to its title and answer with Change, which takes a pick back and keeps your
  words, and with Add words on a pick, which keeps it, also when the answer was finished on
  another device, but never while your cursor is in its box. One whose answer stands in the chat's
  message box has Open chat in place of its keys ([questions.md](questions.md#to-message-box)).
- **Footer of the big area.** All picks (this chat), All picks, all chats (a 1 s hold, so a brush
  never answers everything), and Next chat, on a row of its own above the note so it never moves. Once every
  waiting chat is answered, Next chat reads "All answered", goes dark, and the footer says SEND is
  ready.
- **Working timers** count from the start of the chat's turn, on the board and in the Watch column.
  The host keeps its status time per connection, so a reconnect starts that one over at the chat's
  last activity.
- **Under it:** the [catch-up line](#catch-up-line), three counts (Needs you, READY, Working), the
  gauges and the running script, To do, Next up (tap a row to focus that chat) and Running now (tap
  a row to open that chat on the board; the Working count scrolls to it). A project's name in a row
  opens the project; it takes at most 38% of the row, so the middle is always the row's own key.
- **Bars.** Back, Settings and the clock at the top; New chat, SEND's legend and SEND at the bottom.
  With big text on a narrow phone each takes a second line; "Board" and SEND are never squeezed.
- **A phone on its side** (wider than high, under 500 px high) has no room for side lists. The
  question starts right under one thin row (project, chat, wait timer, Open chat, Next chat), so
  its Take pick shows without scrolling. The counts, gauges, To do, Next up and Running now follow
  further down the same page. The strip stays at the bottom, thin and without gauges. The chat
  beside the question and the Mark up pad each take the whole height above it.
- **Lists in the big area.** The review, READY, a project, a to-do's Run card and a script's log
  open in the big area in place of the round, each with a Close key that returns to it. SEND stays
  where it is.

With nothing waiting the big area shows a large clock, the date, the gauges and the running script
sized up, and the catch-up line; the page leaves the gauges and script out then.

## Keys and words

- **Only a key you cannot press looks dead.** The dim face with grey letters comes from `disabled`. A
  live key beside more important ones (Settings, Close) is `quiet`: the dim face with letters of at
  least 4.5 to 1 contrast. A lit key's letters are dark violet, and darker still where the Asks you
  colour is too deep for that (pink and red in a light theme).
- **SEND** reads "Sending..." and takes no press until the host has every answer.
- **Questions are Markdown.** A title is shown in plain words, the text and the pick through the
  chat's renderer. A finished chat's reply in a list is plain words too (`plainReplyText`).
- **Interface size reaches the board.** Every text size, line height and box as high as its words in
  the board's styles goes through `boardText(theme, size)` (`text-size.ts`); `size` is what it is at
  the size the app starts with. Give a box around words a `minHeight`, not a `height`. The questions'
  text and picks follow the chat's own text size instead.

## Chat beside the question

On a phone, Open chat shows the chat on the board with its question at hand, so you can read what
the agent did and answer without leaving the round. On the wide board the chat is always there. Both
show the app's own conversation and composer (`agent-embed`), in the app's own theme. Code:
`chat-side-view.tsx` (the chat), `chat-layout.tsx` (where it sits on a phone), `chat-side.ts` (which
chat shows, and the phone's sizes in `BOARD_CHAT_LAYOUT`). The rules below hold for both layouts
unless one is named.

- **Phone upright:** the chat fills the screen, the question is a bar at the bottom naming the first
  card still open. Tap it or pull it up to answer; SEND sits under the question there, so once every
  card has its answer the bar says "Answered, tap SEND" (`question-bar.ts`).
- **Phone on its side:** the question left, the chat right, half the width each. The question has
  the same thin row as alone, less the project and the host, which the chat's own head shows. All
  picks sits under the last card, and the counts stand in the strip as numbers, in the place of
  Settings, so the card's keys have the height.

Rules:

- **It follows the chat in focus.** Next chat, a row and SEND move the chat and its question
  together. On a phone it stays open until you press Close.
- **It never leaves by itself.** Answer in the chat's own message box and its question goes, but
  the chat stays, with where it stands (works, finished, failed) and Mark read (`held-view.tsx` on a
  phone).
- **Looking never clears.** An embedded chat normally counts as read when shown; the board passes
  `readsAgent={false}`, so only Mark read does. Full chat reads it, as anywhere in the app.
- **What the chat opens stays in its place.** Pictures and their mark-up editor draw on a
  `PictureStage` ([Photo edit](photo-edit.md#agent-pictures)); a linked file and the code changes
  open as a page over the chat with Back to chat. The Changes key shows when the chat changed code.
- **Full chat** opens the chat's own screen, with tabs, terminal and files. Its header shows a
  Board key (on the phone an arrow and the board's icon, so the title has room), only for the chat
  the board sent you to, that comes back to the same round. Android's Back does the same there
  ([Back and Forward](back-forward.md)).
- **Typing an answer beside the chat, on a phone, takes the whole question side.** The question's
  head, All picks and Next chat step aside until the keyboard closes (beside the chat on a phone on
  its side Take pick too, so the box has the row), and the card scrolls until the
  whole answer box shows (`answer-typing.tsx`). SEND stays where it is, under the keyboard. On the
  one-page board nothing steps aside: the page ends at the keyboard and scrolls to the card.
  Every box of the board tells its scroll view that it is typed in (`useAnswerField`, or
  `CardWithBoxes` around a card of the app's own). Only one part may scroll: a card that scrolls
  inside itself is squeezed to a strip under a phone on its side, so a box of questions gets
  `isUncapped`. A page never glides to its top, as the glide wins from the scroll to the box.
  The boxes set `disableFullscreenUI`: Android else covers a phone on its side with a white typing
  page of its own.
- **A box lets go of the keyboard before it goes away.** Android hands the focus of a removed box to
  the next one on screen, the chat's message box, and the next words land in the chat. Every key
  that takes an answer box away goes through `afterTyping` (`typing-gate.ts`).
- **A question that closes while you type in it keeps its card.** It was answered on another device,
  or its agent dropped it. The card says so, your words stay in the box with Copy my words, and it
  goes when you press Close (`closed-question.ts`). Those words are never sent. While the cursor is
  in a box, another device's half answer waits; when you leave the box, the words you typed there win.
- **A picture opened in the chat closes the keyboard,** which would cover it.
- **Android's Back** closes the picture or page first, then on a phone lowers the question and
  closes the chat, and only then leaves the board.
- **The pages take the chat's place.** While the review, a project, a log or the pad is open the
  chat is away; Close brings it back.

## Answer review

SEND's legend is an LCD window left of SEND: "N answers" over "N projects" ("N chats" on the wide
board). It counts every set answer on the board plus every reply waiting to go (`countReadyToSend`
in `model.ts`); projects count by name. Tapping it opens the review, grouped by chat in queue order,
each answer with Change (focuses that chat, on that question) and Take out (`review.ts`,
`takeOutAnswer`). Take out saves an empty answer instead of deleting this device's copy, so a host's
older copy of the same answer can not come back. SEND sends for every chat whatever the review
shows. A SEND from the review brings the round back at once, and the answers it took stay on the
cards until the whole SEND is over (`holdSendingAnswers` in `model.ts`): each message clears this
device's answers as it goes, so the review would empty and the cards open again in between.

A tap and a hold on SEND do in each chat what they do on its message box's Send, for answers and for
READY replies ([docs/questions.md](questions.md#a-tap-and-a-hold-on-send)).

## READY

The third count, with an amber lamp: chats that finished and are unread (workspace status
`attention`) or failed (`failed`), from every host (`ready.ts`). Background and archiving workspaces
stay out. The list puts failed chats first, then the oldest. On the wide board it is the Finished
lamp's list, and a chat's reply is read and answered in the chat itself. On a phone a row has: the
chat, its project, its host, how long ago, and the last reply's first lines (Show more for
the rest, when there is more) or why it failed (the failing agent's `lastError`). Keys: Reply, Open, Mark read, and on iOS
and Android a picture key (see [Mark-up pad](#mark-up-pad)).

- **Looking never clears.** Opening the list or a reply changes nothing on the host. Only Mark read
  does: `clearAgentAttention` for every unread agent in the chat (the chat's own agent when none
  is loaded), and the chat leaves READY on every device. A chat read elsewhere, in the app or on
  the Mac, leaves the list the same way.
- **A phone's Reply goes with SEND.** Reply opens a field under the row. What you type is kept on this
  device until you SEND it or take it out, also across a reload or a restart (`reply-store.ts`). It
  counts in SEND's legend, shows in the review, and SEND sends it to the chat's own agent as a plain
  message (`board-send.ts`). Needs you does not see these replies. Each agent has a reply of its own,
  so words for the agent before a `/clear` and words for the new one never mix.
- **Change on a reply opens its own box.** In the review, Change opens the reply's row in this list.
  The agent he wrote to can have no row: the workspace went on with a new agent, or he read the chat
  meanwhile. Its reply then gets a row over the list, with that agent's last words, the reply box and
  Open for that agent's chat.
- **A reply whose chat was archived before SEND stays behind.** A message to an archived chat brings
  the chat back, so SEND leaves the reply out and does not count it. The same goes when only the agent
  was archived, by `/clear` or `/exit`: the reply was for that agent, so a new agent in the workspace
  gets an empty box and never the old words. A red card over the phone's page,
  or over the wide board's list, shows your words with Copy my words and Take out
  (`left-replies.tsx`). Unarchive the chat and the reply is in SEND again. While a host is offline
  nobody knows what was archived there, so its replies stay in SEND.
- **Open,** on a phone, shows the chat [on the board](#chat-beside-the-question), still unread, with
  Mark read beside it. Close goes back to the READY list, and the chat you had picked in the round
  stays picked.

## Mark-up pad

A finished chat whose last reply shows a picture gets a lit Mark up key, in its READY row on a phone
and under the chat on the wide board; one without a
picture gets Show me, which asks the agent for a screenshot (the same message as the chat's Show
me chip, see [Photo edit](photo-edit.md#agent-pictures)). The chat then leaves READY while the agent
works and comes back with Mark up lit.

Mark up opens the pad in the chat's or the big area's place: the photo editor on the reply's first
picture, headed "Mark up · to <chat>", with Blank page, Close and Send to agent. Blank page swaps
the picture for a white page (a 1600×1200 PNG made on the device). Send to agent sends the picture,
its close-ups and the `N: note` list to that chat's own agent at once, shows "Sent to <chat>" and
brings the round back; it does not go through SEND, because a picture has no answer card to review.
The send is recorded like a chat send, so the checklist and before and after show in the chat. On
the white page the key says Agent's picture and goes back.

- **An unsent drawing stays.** Close, Android's Back, a tap on another chat or a send that failed
  all leave it in `markup/session.ts`; Mark up on the same reply shows it again, undo steps
  included, on the page drawn on last. A new reply is a new picture, so only the white page's
  drawing carries over. It goes once it is sent, once every mark is undone, or when the app
  restarts. Because it stays, Close does not ask.
- **Android's Back takes one step:** an open note or text box closes with its words saved, then
  the pad closes, then the board. The editor and the pad's wait view take the press themselves,
  because only a modal gets it for free. Escape on an iPad keyboard does nothing on the pad.

- **The pad does not cover the board,** so the list and SEND stay. A phone's big area scrolls, so
  there the editor covers the screen instead.
- **Only READY chats get the key.** A running chat has no root agent on its board row, and its
  picture may change while you mark it.
- **Web has no pad.** The editor draws with Skia, which ships for native only.

## Catch-up line

"6 waiting · 4 finished · 1 failed" (`catch-up.ts`), over a phone's counts and in its idle view. The
wide board has no such line: its three lamps say the same. A part at zero is left out; all zero
reads "Nothing needs you", unless [a host is away](#a-host-that-is-away). Each number is a key:
waiting opens the round, finished opens READY with only finished chats, failed READY with only
failed ones. The READY count opens all of them.

## A host that is away

The board draws a chat from the device's own copy, so without its host it looks as live as ever. A
gray line names each host that is away and says chats there may be missing: under the tabs on the
wide board, under the clock on a phone's page (one line on a phone on its side). It is the line
[Needs you](needs-you.md) has. An empty list or box says so ("Nothing needs you", "Nothing running") only
while every host has sent its chats: on a host's first try it says it is loading, and while a host is
away it says nothing, and the phone's empty boxes and the head's zero counts are left out
(`away-line.tsx`, `idleWords`). Beside a phone's question the chat's own Reconnecting pill says it.

## Act where the wait is

A chat in focus that waits only on commands (no question, no permission) shows its to-dos where a
question would be: in the answer box on the wide board (`dock-todo.tsx`), as a card under the crumb
on a phone (`CommandCard`, `bigCommandTodos` in `todos.ts`). Each has the item's sentence, then its
[steps](owner-todos.md#what-a-command-is-for) with what each does, its machine and "needs your
password", then Skip and Done. With one command the sentence shows only when it adds something to
the title, by the same rule as Needs you. A C-number alone says nothing, so it is only in the small
line.

- **One lit key:** Run on the first step not run yet, over all the chat's to-dos. Every other key is
  quiet and works.
- **No words from the agent:** Run is quiet. The wide board shows the command in full and lights "Ask
  what it does", which asks the agent in the chat. A phone shows the command's first line and lights
  Open chat, or Show command beside the chat. The board does this also for asks older than titles,
  where Needs you lights Run: here you decide without the chat in sight.
- **A step that ran** shows a tick, and one whose last run failed shows Run again.
- **Skip opens in place of the steps**, so its reasons are in sight on a short card. While it is
  open the sentence always shows, to say what you skip, the Skip key reads Cancel and Done is gone,
  in the To do block too.

Run opens the same Run card as To do. The running script is a key: it opens the script's log
(progress, start time, summary, log path and the last output). A script that ends while open says so
instead of closing. No Stop key here either.

## Projects

The project name over the chat, and on a phone's rows, is a key that opens the project:
its chats in four groups (need you, working, finished, failed), New chat in that project, and
Project page. A chat is in a project by its host's project id (`projects.ts`), the same grouping
the sidebar uses; a `project=` label never counts, and a chat with no project id has no key.
Tapping a chat that needs you focuses it; a working chat opens; finished and failed rows are READY
rows.

## Plan limits

The gauges are the windows you pinned for the sidebar (`effectiveUsagePins`, window pins only;
the default pins are each source's summary windows, the 5 hour and the week). They come from every
connected host that reports usage, one reader per host, and the same account seen on two hosts
shows once, from the fresher report. A gauge always shows the share used, whatever the sidebar's
"display as" says, so a full bar always means near the limit. 20 segments with ticks at a quarter,
half and three quarters; amber from 80 %, red from 95 % (`gauges.ts`). The readout is the percent
and the reset time. A phone shows 2, a tablet 4; over that the most used stay, in pin order.

## Running script

Any running [script job](script-jobs.md) on any host that has `features.scriptJobs`: a green lamp,
its title, the bar from `scriptJobProgress` (amber when it runs past its estimate) and the time
since it started. It stands under the wide board's lamps. More than one shows the oldest and "+N".
There is no Stop key on the board; stop a script from its chat.

## To do

The owner's [to-dos](owner-todos.md) from every chat, the ones naming a command first and the
[old](owner-todos.md#old-asks) ones last, in a closed "Older (4)" group that no count includes. The
wide board has them as chats in Needs you's list, each with its to-dos in the answer box. A phone has
a To do block. A row with one command leads with what it does, then the small line, then the item's
sentence only when it [adds something](owner-todos.md#what-a-command-is-for). A row with several has
the sentence, then the same two lines for the next command only. Under that come the host and chat,
and the keys in one line. Run on the next step is lit once the agent said what it does. Run keys
show only for hosts with `features.ownerTodoCommands`, since only they take the run report that
ticks a row off. Skip shows on rows that name a command and opens its reasons [inside the
row](owner-todos.md#skip). Done is always there.

Run opens the chat's own Run card (`BoardRunCard`), in the answer box or in the big area; its output
streams there. A clean run ticks the item off on every device, and its view stays open with the
output until you leave it (`shownTodoRun`). A run that ended with another exit code shows
"C35 ran, exit 1" in red on the row until it runs clean or Done.

## The new-ask alert

When a chat starts to wait, the board washes in the asking colour (1.2 s ease in), one chime plays
and the Needs you lamp flashes. After the settle time (3 minutes, or 20 s in the settings) with no
touch, the wash settles: the board is dark again with a wide edge in the asking colour that
breathes (.45 to 1, 3.6 s, back and forth). A touch anywhere on the board, or nothing left
waiting, ends all of it at once.

What counts as a new ask (`alert.ts`, `detectNewAsks`): a chat whose wait began after the board
opened, or a chat seen before whose wait start moved later and that now asks something it did not
ask before (a question, permission or command; a chat with only a reply to read always counts).
The wait start is the host's `statusEnteredAt`, so these never count:

- an answer typed elsewhere: the chat only leaves;
- a re-render, or a reconnect that brings the same chats back with their old start times;
- a host that connects late with chats that began waiting before the board opened;
- a chat that ran after one answer and waits again on the questions it still had open;
- a chat with no start time.

With reduce motion on the wash appears without the ease, the lamp blinks at half speed and the
edge stays steady instead of breathing.

The wash sits behind the opaque panels at 45 % strength, so text keeps its contrast.

## Sounds

Two clips made in code (`sounds.ts`): the chime, two soft rising notes (E5 then A5), and a 20 ms
key-click tick (filtered noise). They are WAV bytes played through the app's audio engine, one
engine per sound so a click never waits behind a chime. Volume scales the samples. Native keys also
tick with `expo-haptics` (selection), behind `supportsTouchHaptics`.

- **Web** needs a user gesture before audio plays: the first touch on the board unlocks it, so a
  board opened and never touched stays silent until touched.
- **iOS** plays in silent mode (`playsInSilentMode`) and ducks other audio while a clip plays.
- **iOS and Android** play nothing while the app is in the background; the chime only plays for an
  ask that arrives while the board is on screen. Each native play writes a temp file first, so a
  click can trail the touch a little.

## Board settings

The Settings key opens a panel. Android's Back and Escape close it before they do anything else
(`step-back.ts`). Saved per device in app settings (`controlBoard`):

| Setting         | Values                       | Default |
| --------------- | ---------------------------- | ------- |
| Sound           | on, off                      | on      |
| Key click       | on, off                      | on      |
| Volume          | low, medium, high            | medium  |
| Settle after    | 3 min, 20 s                  | 3 min   |
| Street graphics | auto, high, medium, low, off | auto    |
| Moving camera   | on, off                      | on      |
| Keep it warm    | on, off                      | on      |

Sound off silences the chime and the click; Key click off drops the click and the haptic tick.
Play sounds the chime at the chosen volume even with Sound off. The rows under Street graphics show
only while it is not Off. When the device leaves the street off by itself, a line under the levels
says why.

## The street

Your projects as a night street over the board's own parts: three.js in a web view, fed by the
chats the board already counts. Everything you can tap in it is also a key on the board, so a board
without the street loses nothing, and a screen reader gets the street as one image with the counts.

**What stands for what** (`scene/street-model.ts`, pure):

| On the street          | On the board                                                               |
| ---------------------- | -------------------------------------------------------------------------- |
| An open shop, sign lit | A sidebar project with a chat that waits, works, failed or finished unread |
| A shut shop            | A project this device has seen before, with nothing going on               |
| A person               | A chat: at the door when it waits, at work inside, by a parcel when done   |
| A mark over a person   | A manager: `role=main` or `role=manager`, or a chat with running subagents |
| People at the back     | Running subagents                                                          |
| A beam over the roof   | How long the first chat has waited: brighter at 10 and at 30 minutes       |
| A drone                | A scheduled run at work                                                    |
| Dry, rain, storm       | The 5 hour limit used most: under 50 %, 50 to 79 %, 80 % and up            |

The street reads the lists the board made (`streetSource` in `board-screen.tsx`), never the stores,
so the two cannot disagree. Two limits: 24 shops and 8 people a shop. Past them, whoever waits gets
the place first and the rest are on the board's keys only.

**Spots.** A project gets its spot the first time something goes on in it and keeps it, with its
sign, on this device (`scene/street-memory.ts`). When all 24 are taken, the project shut the
longest gives its spot up. The sign is the project's first word in A to Z and 0 to 9, 7 letters at
most. No other text of a chat or project goes to the page.

**Taps.** The page sends an id; the app looks it up in the street it sent and drops anything else.
On the wide board a person opens their chat and a shop the chat in it that waits first; a shut shop
says that it is shut. On a phone a waiting person opens that chat's question; any other person, and
a shop, opens the project, with New chat. A shop of chats with no project opens the round.

**Size.** On the wide board: the band over the chat, the slice behind the name while you type, or the
whole right side (Big street, and while nothing waits) (`wide/layout.ts`). The board never picks a
size over yours. The name and the keys on the street are drawn in the web view's own host
(`scene/scene-overlay.tsx`), or the page would paint over them.
A phone has a strip (120 px) and full (`scene/street-size.ts`). It goes small by itself while answers
wait for SEND, a chat is open beside the question, or you draw on a picture, and comes back after. A
size you pick during that stays. While a phone's keyboard is up the street is not there at all.
Android's Back and Escape take the big street down first (`step-back.ts`); the next Back leaves the
board, Escape never does. After a touch on the street its page has the keyboard, so the page sends
its Escape to the app. A wide board under 560 px high and a phone on its side have no street.

**Camera.** `wideView` in `street.js`. A street much wider than it is high looks from closer, down
to where the first floors fill it, and centers on the shops with a project as long as all of them
fit. The frame stops where the houses stop. With more projects it steps back until they fit.
The rain is sized to the frame (`uLens`), so it reaches both sides in a wide window too. Check it at
1180x330, zoomed all the way out, with the 5 hour limit over 50 %.

**Graphics.** High, Medium and Low differ in resolution, mirror, blur and light. Auto
(`scene/runtime/auto.js`) starts at Medium and moves on measured frames; when Low is still too slow
it gives up. A device with no WebGL2, a GPU made of software (test runners, some virtual machines),
that verdict from Auto, or a page that died 3 times in 2 minutes leaves the board as if the setting
were Off, until you pick a level or the app restarts. Off never loads the page.

**What it costs.** Hidden, it draws nothing. After 2 minutes with no touch and no news it draws at
most 30 frames a second. On a GPU made of software, with a level you picked, it draws 2, and
after a frame that held the screen up it rests three times as long, or the board's own keys would
stop answering. Reduce Motion stops the moving camera whatever the setting says.

**Where the web view lives.** `control-board/scene/scene-host.tsx`, mounted once in
`app/_layout.tsx` right after the workspace chrome. The board unmounts whenever another screen
sits on it, and a native view cannot move between React trees, so a page inside the board would
load again on every visit. The host keeps the one page and places it over the board's street
window (`SceneSlot`, measured with `measureInWindow`, through `scene-store.ts`). It paints above
the board and below every later root host (sheets, menus, the command center), so the board hides
it while its own settings panel is open, and the host hides it while the compact sidebar or
explorer is open. While hidden it stays mounted at opacity 0 and gets `visible: false`: the page
stops its animation frames and draws nothing.

**Warm and cold.** Keep it warm on: the host mounts the page 1.5 s after it starts (so it never
slows the first screen), the page builds the street and draws one frame with `gl.finish()` outside
the animation frames (a hidden Android view is not drawn, so its frames do not run), and waits.
Keep it warm off: the page loads when the board shows and goes when it leaves. Until the page has
drawn, its window on the board is dark.

**What can kill it.** iOS (`onContentProcessDidTerminate`) and Android (`onRenderProcessGone`)
may kill a hidden page; the host mounts a new one and counts a page restart. The GPU may drop the
canvas (`webglcontextlost`); the page makes the street again on a new canvas and counts a GPU
rebuild. A new sign also makes a new street, since the signs are part of one merged mesh; the old
one stays on screen until the new one has drawn.

**The numbers.** Entry: the Board press (`markBoardPress` in `useOpenBoard`; else the
moment the scene showed) to the page's first live frame arriving in the app, split warm and cold,
median and count. fps, the screen's rate (the gap between every animation-frame callback, drawn or
not) and touch to motion (a pointer move's event time to the end of the frame that first draws it)
are measured inside the page only: they leave out the compositor and the screen. Test 20 s in
Settings closes Settings and runs a fixed camera path with a storm in the middle; the result waits
in Settings, where Copy puts every number, the device and the layout on one line. Numbers stay in
memory for the app's life.

**The page.** `scene/runtime/`: `plan.js` (which building stands on which spot), `art.js` (the
textures, painted on canvases), `street.js` (the street), `glow.js` (the light of halos, beams and
lamp cones), `auto.js` and `entry.ts` (the bridge).
`three` is a dev dependency bundled by esbuild into the committed `runtime/html.gen.ts` (about
650 KB, 180 KB gzipped). After any change in `runtime/`, `stats.ts`, `software-gpu.ts` or
`street-model.ts`, run `npm run build:scene-runtime --workspace=@getpaseo/app`. On web and
the desktop app the page is a sandboxed `srcdoc` iframe loaded through `import()`, so it stays out
of the web entry chunk.

In a fragment shader, round a kind that comes from a corner and clamp what goes into `pow()`: a GPU
may hand over 1.0000001 for 1, and the bloom turns one "not a number" pixel into a dark square with
the colour (0, 25, 34).

After a size change the page stretches its last picture at once and draws the new size 140 ms after
the last change. On a normal GPU nothing goes black (stretched within 16 ms, sharp after 144 to
192 ms, RTX 3060). A software GPU needs one or two of its own frames first (0.7 to 1.4 s at 2 a
second), which is what the iPad simulator shows.

## Keeping your place

`BoardScreen` unmounts the board when you leave it, so its place lives in an in-memory store
(`place-store.ts`): the chat in focus, the open list (`view`), the lit lamp, what the answer box
shows, the big street, what SEND hid, each list's scroll place, which READY rows are open and which
chat shows. Coming
back by the Board button or the browser's Back reads it again. So does the header's Back arrow on a
wide screen, which keeps the board among the places you opened ([back-forward.md](back-forward.md)).
The project page and New chat open on top of the board, so their Back is `router.back`. Half answers
live in the shared answer store, not here. A reload or app restart starts the board fresh, except
that typed replies come back from this device and half answers from the host.

## Rules

- **Focus.** The oldest waiting chat is in focus unless you picked one. Next chat walks the chats
  that still have an unanswered card and wraps; fully answered chats are skipped.
- **SEND hides what it sent.** A sent question leaves the board at once, before the host closes it,
  so a chat whose questions were all sent leaves the list and a skipped card stays. The hidden set
  prunes itself when the host closes the question. Send itself is Needs you's
  (`needs-you/send-every-chat.ts`): the same message per agent, the same toasts.
- **A SEND that fails says so on the card.** The chat keeps its answers and shows "Not sent" with the
  host's reason on its card, in its row and on the phone's bar; a READY row's reply does the same.
  The next SEND clears the note (`sendFailures` in `place-store.ts`).
- **Half answers are shared.** The board writes the same half answer as Needs you and the chat's
  cards. Type on the board and Needs you shows it; the reverse too. Words left half-typed elsewhere
  are a [draft](questions.md): the box shows them, SEND skips them, and Set or Enter finishes them.
  Files stay on Needs you and in the chat: board cards have no attach.
- **Toasts stay clear of the timer and SEND.** App toasts sit at the top. The board registers the
  chat's head as toast chrome, so a toast drops to just under it; over the wide board's street there
  is nothing to clear. SEND is at the bottom on every layout.
- **New chat** opens `/new`.
- **No app chrome.** `/board` is left out of `shouldShowAppChrome` in `app/_layout.tsx`: no
  sidebar, no keyboard shortcuts but Cmd+F / Ctrl+F for Find in the chat. Back leaves: it goes
  back, or to the host's root when the app opened straight onto the board.
- **Dark in both themes.** The board uses its own palette (`board-colors.ts`). Lit keys and asking
  lamps take `theme.colors.signature`. An agent's Markdown (`dark-scope.tsx`) and the text field are
  inside `ScopedTheme name="dark"`. That reaches only what renders together with it: a part that
  renders alone later takes the app's theme, on web and on native. So the Markdown waits for its
  parser and carries the dark theme's CSS variables on web, the Skip panel is drawn from the palette
  (`skip-panel.tsx`), and the shared cards (question box, permission, plan, to-do Run) show on their
  own surface in the app's theme, as in the chat.
  The component tests' Unistyles stub has one theme and ignores `ScopedTheme`, so it draws the Markdown dark
  on dark. Look at colours in the running app: "the board in a light app theme" in
  `control-board-wide.spec.ts` reads them.
- **Touch first.** Tap and hold only. Keycaps draw their own press (the cap sinks), so they use a
  raw `Pressable` with a lint exception; haptics only behind `supportsTouchHaptics`.

## Start in board mode

Settings → General → "Start in board mode" (`startInBoard`). On start, once settings load and a
host exists, the index route opens `/board` (`resolveIndexStartupRoute` in
`navigation/host-runtime-bootstrap.ts`). While this is on, the board keeps the screen awake
(`useBoardKeepAwake`, expo-keep-awake tag `paseo-control-board`).

## Left open for hours

On a phone or tablet every React render that changes something copies the views above the change, in
native memory. Hermes frees a copy when it collects the small JS handle to it, and it does not see
how much memory hangs on that handle. A board that rendered each second grew until Android killed it,
though the views on screen stayed the same. So nothing on the board renders each second:

- **One timer counts seconds:** that of the chat in a phone's big area (`ElapsedText`). The wide board
  has none. On a phone or
  tablet its ten digits are all there, and a tick tells the native animation driver which one shows.
  The driver is faster than a render, so the seconds wait for the new minute's text before they turn.
  In a browser it is a plain text.
- **Every other time speaks in minutes** (`MinutesText`, `useNow(MINUTE_MS)`): "<1m", "12m",
  "1h 04m". They turn over together with the clock and the plan gauges, so a minute costs one copy
  for all of them. The big timer's minutes turn at their own second and cost one more.
- **What blinks or breathes is not React state.** The Needs you flash and the alert's edge run on the
  platform's own animations (`pulse.tsx`, `pulse.web.tsx`).

This slows the growth, and Hermes cleans up late. A forced collection on the Android emulator gave
back all of it, so it is no leak. Untouched for 200 minutes with the street off, the app went from
814 MB to 939 MB, its highest. Hermes collected by itself three times in the first 70 minutes, back to
about 800 MB each time, then memory climbed about 1.1 MB a minute for 130 minutes with no collection.
The app was still alive.
On 25 December 2026 an Android emulator ran a newer build for 4 h 16 min with the street off and nine
quiet chats: 780 MB at the start, 774 MB at the end, 818 MB at its highest, one collection
by itself. Not measured: a night with the street on, with chats that change, or on an iPad.
Making Hermes collect sooner with a 2 MB buffer per tick did not hold: with the buffer dropped at
once, memory climbed 67 MB a minute.

## Ways in

The Board button in the sidebar's bottom bar, on every screen size (owner Q579): the 4th icon in
the phone's pill (Search, Settings, More, Board) and the last icon of the desktop footer, after
Settings. The footer keeps Board inline at any width; the other icons share the slots left and
move behind the caret first. Board shows once per screen: the desktop project rail has no Board
key (owner Q583). Both buttons open the board through `useOpenBoard`
(`packages/app/src/control-board/open.ts`), which marks the press for the scene's entry time. Taps
on the page record as `screen_board`.

## Check route

- Unit, in `packages/app/src/control-board/`: `model.test.ts` (queue order, Next chat skipping
  answered chats, SEND's answers and projects, what SEND hides, All picks, working chats, timers),
  `review.test.ts` (what the review lists, Take out), `ready.test.ts` (which chats are READY, their
  order, looking never clears, Mark read does), `catch-up.test.ts` (the line for each mix of
  counts), `chat-side.test.ts` (which chat shows beside the question, where Close goes back to),
  `wide/model.test.ts` (what the answer box shows and where an answer goes, what a row says, which
  chat a shop opens), `wide/layout.test.ts` (the street's sizes), `projects.test.ts` (membership by
  host and project id), `alert.test.ts` (which waits count as a new ask; wash, settle and touch),
  `gauges.test.ts` (tones at 79, 80, 94, 95; picking and merging windows), `todos.test.ts` (rows
  from the to-do fields, commands first, a failed run, which to-dos and which lit step the big area
  shows), and the startup cases in `navigation/host-runtime-bootstrap.test.ts`. The street, in
  `scene/`: `street-model.test.ts` (0, 1, 15 and 100 projects against the board's counts, spots,
  seats, signs, what is sent), `street-crew.test.ts` (managers, subagents, drones),
  `runtime/auto.test.ts` (Auto's moves on made-up devices), `runtime/glow.browser.test.ts` (beams and
  lamp cones with corner values a hair off), `runtime/messages.test.ts` (bad messages
  from the page are ignored), `stats.test.ts` (fps, 1 % low, the screen's rate under a cap, touch
  p95), `host-model.test.ts` (warm and cold entries, a page that dies mid-entry or too often),
  `readout.test.ts` (the copied line).
- The whole board in a browser test, with random chats, words, screens and text sizes and with real
  clicks: `board-keys.browser.test.tsx` (each rule under [Keys and words](#keys-and-words), Next chat
  in its place, the rows and lamps), `board-typing.browser.test.tsx` (the box typed in is over the
  keyboard) and `board-away.browser.test.tsx` ([a host that is away](#a-host-that-is-away)).
  `board-testing.tsx` mounts it; use it for the next rule. `question-card.browser.test.tsx`
  has the card, `reply-box.browser.test.tsx` the reply box up to SEND and the replies an archived chat
  leaves behind, `reply-store.test.ts` the kept replies.
- The wide board, e2e: `packages/app/e2e/browser/control-board-wide.spec.ts`. At 1180×820 and 820×1180
  six long questions, three commands, a long command that asks for an OK and a reply of 60 lines: each
  key that answers is whole in the window and takes the tap at its middle, with the street off, on and
  big, and again with 330 px taken for a keyboard. A browser has no soft keyboard, so the slice the
  street leaves while you type needs a device. At 1180×820: the whole round (ten answers, a command,
  the review, failed and finished chats, a reply, a project, one SEND), the new-ask wash, a reload, the
  street (a tap, Big, Escape, nothing waits, the 20 s test, Off), and the chat (a picture, a file, the
  changes, Read chat, Message, a question answered from another client while its box has the cursor, a
  message the host refuses once, Full chat and back).
- The phone's board, e2e: `control-board.spec.ts`, at 390×844 by tapping. A pick in one chat, words in
  the other, one SEND, and each chat got only its own lines. The finished count opens READY, Mark read
  removes the row, a project page's Back returns to the same chat with the typed answer. The street:
  the strip, full, a tap, away and back, Off. The chat: the bar, the sheet, SEND, Full chat and back.
  On its side (844×390, 844×345 for one with system bars, 667×375) the question, Next chat and SEND are
  in view, alone and beside the chat.
- Commands, e2e: `control-board-commands.spec.ts`. A chat with three commands, one with a long
  sentence and one command, and one whose agent gave no words: at 1180×820 and 820×1180 with the
  street on, the lit key is in reach with no scroll. Then a clean run ticks its step, Skip, and Ask
  what it does. At 390×844 by tapping: Run and Done. A chat 8 days old: in the closed Older group on
  both layouts, opened it has its age and keys.
- The specs seed mock chats and write their shots to `packages/app/test-results/`. The runner's GPU is
  software, so Auto leaves the street off there; a case that needs it picks Low.
- The wide board, on an iPad: pick a question and tap "Or your own words": the box and its keys stand
  right above the keyboard, the street is the slice behind the name, and the chat keeps the rest. Tap
  Message and type in the chat's own box: it stays above the keyboard. Turn the iPad: the same chat and
  the same half answer, and the shade behind the name as wide as the street.
- Chat beside the question, on a device (a web page cannot show these): tap the chat's message box
  with the soft keyboard up, the box stays visible above it and the question does not jump; tap "Or
  your own words" and type: the question and the whole box show right above the keyboard with no
  empty strip, and the keys are back once it closes; with the phone's question down, only its bar
  shows down to the screen's edge; open a picture, press Mark up, draw and press Done, the editor
  stays in the chat's place and the picture lands in the message box; on Android press Back step by
  step. With the keyboard up in the message box tap a picture: the keyboard goes at once. Type in an
  answer box and answer the same question from another device: the keyboard stays up, the next
  letters land in the same box, and Close takes the card away. Put the host out of reach, press
  SEND: the card says "Not sent" and keeps its answers.
- Street, on a device: open the board with chats that wait, work and finished. Tap a waiting person:
  their chat opens. Tap a shop: the chat there that waits first opens (its project on a phone). On a
  phone, answer a question and see the street go small, then SEND and see it come back. Settings →
  Test 20 s, wait, Settings → Copy, and paste the line to the agent. On Android open the full
  street, then Settings, and press Back three times: Settings closes, the street goes down, the
  board closes. Turn a phone on its side: the question and Take pick show without scrolling; type in
  "Or your own words" and see the box above the keyboard, with no white typing page over the board;
  the same with the phone upright. Leave for a chat and come back: the street is there at once. Turn
  on the system's Reduce Motion: the camera stands still.
- Street, the page alone: open `runtime/html.gen.ts`'s HTML in an iframe that answers `bridgeReady`
  with an `init` message. Headless Chromium needs `--use-angle=gl-egl --ignore-gpu-blocklist` to
  draw on the real GPU.
- Mark-up pad, on an Android emulator or iPad with a debug build: have a chat's agent post a
  screenshot as a Markdown image and finish. On the board, open the finished chat: a lit Mark up.
  Tap it: the board shows the picture with "Mark up · to <chat>". Drop a pin, type a note and
  press Android's Back three times: the note closes, the pad closes, the board closes. Open the
  board and Mark up again: the pin and its note are there. Draw a pen line, drop a pin
  with a note, tap Send to agent: "Sent to <chat>" shows, the round comes back, and the chat has
  the picture with `1: <note>`. Mark up again and tap Blank page: a white page replaces the
  picture. A finished row with no picture shows Show me; tapping it sends the screenshot ask.
- Memory, on Android: leave the board open with chats that wait and run `adb shell dumpsys meminfo
<app id>` once a minute for 30 minutes, with developer mode off (`expo start --no-dev --minify`).
  The "Native Heap" total gains less than 5 MB a minute. To tell a leak from late collection, send
  Hermes `HeapProfiler.collectGarbage` over its debugger connection twice before and after an
  untouched stretch. The same total after both means no leak. `adb shell am send-trim-memory` works
  only once per app start. `ticks.browser.test.tsx` holds what one second may render.
- Sounds: open the board, tap once, open Settings and press Play; press keys to hear the click.
- By eye: run the dev daemon and web Metro, open `/board` at 1180×820, 820×1180, 390×844 and 844×390.
