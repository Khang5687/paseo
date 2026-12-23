# Control board

`/board` is a full-screen page for an iPad on the desk or a phone in the hand: one waiting chat at
a time in a big area, a rail with what comes next and what is running, and one SEND key that sends
every answer you set. It shows the same chats as [Needs you](needs-you.md) and answers through the
same answer store, so the two pages always agree.

Code: `packages/app/src/control-board/`. The route is `packages/app/src/app/board.tsx`.

The board keeps four promises; every part below follows them:

1. **One selection.** A chat picked anywhere on the board (Next up, a project, the review, a
   catch-up count) is the one in focus everywhere on it. Nothing moves your pick by itself: a chat
   arriving or leaving never takes focus from the one you picked while it still waits.
2. **One truth.** The board reads the host's state, never its own copy. An answer set on the Mac,
   a chat read in another app, a to-do run elsewhere: the board changes with it.
3. **One way back.** Back from a chat, a log, the project page or New chat returns to the same
   round: the same chat in focus, the same list open, the same chat beside it, the same scroll
   place, your half-typed answers and replies. See [Keeping your place](#keeping-your-place).
4. **Works without graphics.** Lamps, LCD windows and keycaps are drawn with views and borders;
   no images, no 3D, nothing that needs a GPU.

## What is on it

- **Big area.** The chat in focus: its crumb, host, question lamps, how long it has waited, its
  permission boxes, its [commands](#act-where-the-wait-is), or the "asks in its reply" line with a
  lit Open chat.
  Then one card per open ❓ question: the agent's pick on a lit Take pick key, or your own words
  and Set. An answered card folds to one green line with Change.
- **Footer of the big area.** All picks (this chat), All picks, all chats (a 1 s hold, so a brush
  never answers everything), and Next chat. Once every waiting chat is answered, Next chat reads
  "All answered", goes dark, and the footer says SEND is ready.
- **Working timers** count from the start of the chat's turn, on the board and in the Watch column.
  The host keeps its status time per connection, so a reconnect starts that one over at the chat's
  last activity.
- **Rail.** The [catch-up line](#catch-up-line), three counts (Need you, READY, Working), To do,
  Next up (tap a row to focus that chat) and Running now. On a tall iPad To do spans the width
  above Next up and Running now.
- **Strip.** Back, the clock, the plan-limit gauges two by two, the running script, then Settings,
  New chat, SEND's legend and SEND. A tall iPad has no room for one row: the keys share Back's row
  and the gauges and script take a row under it. A phone puts Back, Settings and the clock in a
  top bar, the gauges and script in a panel under the counts, and New chat, the legend and SEND in
  the bottom bar.
- **A phone on its side** (wider than high, under 500 px high) has no room for side lists. The
  question starts right under one thin row (project, chat, wait timer, Open chat, Next chat), so
  its Take pick shows without scrolling. The counts, gauges, To do, Next up and Running now follow
  further down the same page. The strip stays at the bottom, thinner and without gauges. The chat
  beside the question and the Mark up pad keep their own layouts there, since each needs the whole
  height.
- **Lists in the big area.** The review, READY, a project, a to-do's Run card and a script's log
  open in the big area in place of the round, each with a Close key that returns to it. The rail
  and SEND stay where they are.

With nothing waiting the big area shows a large clock, the date, the gauges and the running script
sized up, and the catch-up line; the strip leaves the gauges and script out then.

## Chat beside the question

Open chat shows the chat on the board, next to its question, so you can read what the agent did
and answer without leaving the round. It is the app's own conversation and composer
(`agent-embed`), in the app's own theme. Code: `chat-side-view.tsx` (the chat), `chat-layout.tsx`
(where it sits), `chat-side.ts` (which chat shows, and every size in `BOARD_CHAT_LAYOUT`).

- **iPad on its side, Mac:** the question left (40 %, at most 680 px), the chat right. The rail
  folds to one line of counts above them.
- **iPad upright:** the chat on top, the question under it, a handle between them. The split is
  kept on the device (`chat-split-store.ts`); neither half goes under a quarter.
- **Phone:** the chat fills the screen, the question is a bar at the bottom naming the first card
  still open. Tap it or pull it up to answer; SEND sits under the question there, so once every card
  has its answer the bar says "Answered, tap SEND" (`question-bar.ts`).

Rules:

- **It follows the chat in focus** and stays open until you press Close. Next chat, a Next up pick
  and SEND move both sides together.
- **It never leaves by itself.** Answer in the chat's own message box and its question goes, but
  the chat stays. The question side then says where the chat stands (works, finished, failed) with
  Mark read and Next chat (`held-view.tsx`).
- **Looking never clears.** An embedded chat normally counts as read when shown; the board passes
  `readsAgent={false}`, so only Mark read does. Full chat reads it, as anywhere in the app.
- **What the chat opens stays in its half.** Pictures and their mark-up editor draw on a
  `PictureStage` ([Photo edit](photo-edit.md#agent-pictures)); a linked file and the code changes
  open as a page over the chat with Back to chat. The Changes key shows when the chat changed code.
- **Full chat** opens the chat's own screen, with tabs, terminal and files. Its header shows a
  Board key (on the phone an arrow and the board's icon, so the title has room), only for the chat
  the board sent you to, that comes back to the same round. Android's Back does the same there,
  after whatever is open over the chat (a sheet, the sidebar, the explorer) has closed.
- **Typing an answer takes the whole question side.** On an iPad the soft keyboard leaves about
  330 points, so the question's head, the picks and Next chat step aside until it closes, and the
  card scrolls until the whole answer box shows (`answer-typing.tsx`). SEND stays where it is, under
  the keyboard. Each part gives way only for what the keyboard takes beyond the keys under it. On a
  phone's one-page board nothing steps aside: the page ends at the keyboard and scrolls to the card.
  The boxes set `disableFullscreenUI`: Android else covers a phone on its side with a white typing
  page of its own.
- **A box lets go of the keyboard before it goes away.** Android hands the focus of a removed box to
  the next one on screen, the chat's message box, and the next words land in the chat. Every key
  that takes an answer box away goes through `afterTyping` (`typing-gate.ts`).
- **A question that closes while you type in it keeps its card.** It was answered on another device,
  or its agent dropped it. The card says so, your words stay in the box with Copy my words, and it
  goes when you press Close (`closed-question.ts`). Those words are never sent. While the cursor is
  in a box, another device's half answer waits; when you leave the box, the words you typed there win.
- **A picture opened in the chat's half closes the keyboard,** which would cover it.
- **Android's Back** closes the picture or page first, then lowers the phone's question, then
  closes the chat, and only then leaves the board.
- **The lists keep the big area.** While the review, READY, a project, a log or the pad is open the
  chat side is away; Close brings both back.

## Answer review

SEND's legend is an LCD window left of SEND: "N answers" over "N projects". It counts every set
answer on the board plus every reply waiting to go (`countReadyToSend` in `model.ts`); projects
count by name. Tapping it opens the review in the big area, grouped by chat in queue order, each
answer with Change (focuses that chat, card open) and Take out (`review.ts`, `takeOutAnswer`).
Take out saves an empty answer instead of deleting this device's copy, so a host's older copy of
the same answer can not come back. SEND sends for every chat whatever the review shows; after a
SEND from the review the big area goes back to the round.

## READY

The third count, with an amber lamp: chats that finished and are unread (workspace status
`attention`) or failed (`failed`), from every host (`ready.ts`). Background and archiving
workspaces stay out. The list puts failed chats first, then the oldest. A row: the chat, its
project, its host, how long ago, and the last reply's first lines (tap for the whole reply) or
why it failed (the failing agent's `lastError`). Keys: Reply, Open, Mark read, and on iOS and
Android a picture key (see [Mark-up pad](#mark-up-pad)).

- **Looking never clears.** Opening the list or a reply changes nothing on the host. Only Mark read
  does: `clearAgentAttention` for every unread agent in the chat (the chat's own agent when none
  is loaded), and the chat leaves READY on every device. A chat read elsewhere, in the app or on
  the Mac, leaves the list the same way.
- **Reply goes with SEND.** Reply opens a field under the row. What you type is kept on this
  device, counts in SEND's legend, shows in the review, and SEND sends it to the chat's own agent
  as a plain message (`board-send.ts`). Needs you does not see these replies.
- **Open** shows the chat [on the board](#chat-beside-the-question), still unread, with Mark read
  beside it. Close goes back to the READY list, and the chat you had picked in the round stays
  picked.

## Mark-up pad

A finished READY row whose last reply shows a picture gets a lit Mark up key; one without a
picture gets Show me, which asks the agent for a screenshot (the same message as the chat's Show
me chip, see [Photo edit](photo-edit.md#agent-pictures)). The row then leaves READY while the agent
works and comes back with Mark up lit.

Mark up opens the pad in the big area: the photo editor on the reply's first picture, headed
"Mark up · to <chat>", with Blank page, Close and Send to agent. Blank page swaps the picture for
a white page (a 1600×1200 PNG made on the device). Send to agent sends the picture, its close-ups
and the `N: note` list to that chat's own agent at once, shows "Sent to <chat>" and brings the
round back; it does not go through SEND, because a picture has no answer card to review. The send
is recorded like a chat send, so the checklist and before and after show in the chat. On the white
page the key says Agent's picture and goes back.

- **An unsent drawing stays.** Close, Android's Back, a tap on another chat or a send that failed
  all leave it in `markup/session.ts`; Mark up on the same reply shows it again, undo steps
  included, on the page drawn on last. A new reply is a new picture, so only the white page's
  drawing carries over. It goes once it is sent, once every mark is undone, or when the app
  restarts. Because it stays, Close does not ask.
- **Android's Back takes one step:** an open note or text box closes with its words saved, then
  the pad closes, then the board. The editor and the pad's wait view take the press themselves,
  because only a modal gets it for free. Escape on an iPad keyboard does nothing on the pad.

- **The pad sits in the big area,** not over the board, so the rail and SEND stay. A phone's big
  area scrolls, so there the editor covers the screen instead.
- **Only READY rows get the key.** A running chat has no root agent on its board row, and its
  picture may change while you mark it.
- **Web has no pad.** The editor draws with Skia, which ships for native only.

## Catch-up line

"6 waiting · 4 finished · 1 failed" (`catch-up.ts`), at the head of the rail and large in the
idle view. A part at zero is left out; all zero reads "Nothing needs you". Each number is a key:
waiting opens the round, finished opens READY with only finished chats, failed READY with only
failed ones. The READY count opens all of them.

## Act where the wait is

A chat in focus that waits only on commands (no question, no permission) shows each to-do as a card
under its crumb (`CommandCard`, `bigCommandTodos` in `todos.ts`): the item's sentence in full, then
its [steps](owner-todos.md#what-a-command-is-for) with what each does, its machine and "needs your
password", then Skip and Done. A C-number alone says nothing, so it is only in the small line.

- **One lit key in the big area:** Run on the first step not run yet, over all the chat's to-dos.
  Every other key is quiet and works. The street gives that step its room, as it does a question.
- **No words from the agent:** the step shows the command's first line, Open chat is lit and Run is
  quiet. With the chat already beside the card it is Show command. The board does this also for asks
  older than titles, where Needs you lights Run: here he decides without the chat in sight.
- **A step that ran** shows a tick, and one whose last run failed shows Run again.
- **Skip opens in place of the steps**, so its reasons are in sight on a short card. While it is
  open the Skip key reads Cancel and Done is gone, in the To do block too.

Run opens the same Run card as To do. The running script on the strip is a key: it
opens the script's log in the big area (progress, start time, summary, log path and the last
output). A script that ends while open says so instead of closing. No Stop key here either.

## Projects

The project name in the crumb and on rail rows is a key that opens the project in the big area:
its chats in four groups (need you, working, finished, failed), New chat in that project, and
Project page. A chat is in a project by its host's project id (`projects.ts`), the same grouping
the sidebar uses; a `project=` label never counts, and a chat with no project id has no key.
Tapping a chat that needs you focuses it; a working chat opens it; finished and failed rows are
READY rows.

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
since it started. More than one shows the oldest and "+N". There is no Stop key on the board; stop
a script from its chat.

## To do

The owner's [to-dos](owner-todos.md) from every chat, the ones naming a command first and the
[old](owner-todos.md#old-asks) ones last, in a closed "Older (4)" group that the block's number
leaves out and the big area never shows. A row has the item, its host and chat, what the next
command does, and its keys in one line: beside the text where there is room (a tall iPad), else
under it. Run on the next step is lit once the agent said what it does. Run keys show only for hosts with `features.ownerTodoCommands`, since only they take the run report
that ticks a row off. Skip shows on rows that name a command and opens its reasons
[inside the row](owner-todos.md#skip). Done is always there.

Run opens the chat's own Run card in the big area (`TodoRunView`); its output streams there. A
clean run ticks the row off on every device and the big area goes back to the round. A run that
ended with another exit code shows "C35 ran, exit 1" in red on the row until it runs clean or Done.

## The new-ask alert

When a chat starts to wait, the board washes in the asking colour (1.2 s ease in), one chime plays
and the Need you lamp flashes. After the settle time (3 minutes, or 20 s in the settings) with no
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
A waiting person opens that chat's question; any other person, and a shop, opens the project, with
New chat. A shop of chats with no project opens the round.

**Size** (`scene/street-size.ts`, pure). Tablets and wide windows: small (120 px), half or full, by
the handle or the size key; half is the first size (40 % of the room, 35 % in a tall window), and
small or half is kept on the device. When a question comes up under half, the street gives up what
the first card to answer needs to show its keys, never less than small (`scene/ask-room.ts` measures
it). It does that once for each question, so nothing moves while you read; a turned window measures
again, and so does a card whose key is still cut off, since one squeezed to nothing cannot tell how
much is missing. A size you pick while chats wait stays until none waits or you leave the board. A phone has a
strip and full. The street goes small by itself while answers wait for SEND, a chat is open beside
the question, or you draw on a picture, and comes back after. A size you pick during that stays.
Android's Back and Escape take the full street to the size it had before (`step-back.ts`); the next
Back leaves the board, Escape never does. After a touch on the street its page has the keyboard, so
the page sends its Escape to the app.
While a soft keyboard is up, and in a wide board with under 560 px of room (a low window, a phone on
its side), the street is not there at all.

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
textures, painted on canvases), `street.js` (the street), `auto.js` and `entry.ts` (the bridge).
`three` is a dev dependency bundled by esbuild into the committed `runtime/html.gen.ts` (about
650 KB, 180 KB gzipped). After any change in `runtime/`, `stats.ts`, `software-gpu.ts` or
`street-model.ts`, run `npm run build:scene-runtime --workspace=@getpaseo/app`. On web and
the desktop app the page is a sandboxed `srcdoc` iframe loaded through `import()`, so it stays out
of the web entry chunk.

## Keeping your place

`BoardScreen` unmounts the board when you leave it, so its place lives in an in-memory store
(`place-store.ts`): the chat in focus, the open list (`view`), what SEND hid, each list's scroll
place, which READY rows are open, replies, and the chat side (open or not, and which chat). Coming
back by the Board button or the browser's Back reads it again. So does the header's Back arrow on a
wide screen, which keeps the board among the places you opened ([back-forward.md](back-forward.md)).
The project page and New chat open on top of the board, so their Back is `router.back`. Half answers
live in the shared answer store, not here. A reload or app restart starts the board fresh; the
upright iPad's split is saved on the device, and a half answer the host already holds comes back
from it.

## Rules

- **Focus.** The oldest waiting chat is in focus unless you picked one. Next chat walks the chats
  that still have an unanswered card and wraps; fully answered chats are skipped.
- **SEND hides what it sent.** A sent question leaves the board at once, before the host closes it,
  so a chat whose questions were all sent drops out and a skipped card stays. The hidden set prunes
  itself when the host closes the question. Send itself is Needs you's
  (`needs-you/send-every-chat.ts`): the same message per agent, the same toasts.
- **A SEND that fails says so on the card.** The chat keeps its answers and shows "Not sent" with the
  host's reason on its card, in Next up and on the phone's bar; a READY row's reply does the same.
  The next SEND clears the note (`sendFailures` in `place-store.ts`).
- **Half answers are shared.** The board writes the same half answer as Needs you and the chat's
  cards. Type on the board and Needs you shows it; the reverse too. Words left half-typed elsewhere
  are a [draft](questions.md): the box shows them, SEND skips them, and Set or Enter finishes them.
  Files stay on Needs you and in the chat: board cards have no attach.
- **Toasts stay clear of the timer and SEND.** App toasts sit at the top. With a chat in the big
  area the board registers its head as toast chrome, so a toast drops to just under the head with
  the wait timer. SEND is at the bottom on every layout.
- **New chat** opens `/new`.
- **No app chrome.** `/board` is left out of `shouldShowAppChrome` in `app/_layout.tsx`: no
  sidebar, no keyboard shortcuts. Back leaves: it goes back, or to the host's root when the app
  opened straight onto the board.
- **Dark in both themes.** The board uses its own palette (`board-colors.ts`). Lit keys and asking
  lamps take `theme.colors.signature`. Shared parts that read the theme (the permission card, the
  text field) sit inside `ScopedTheme name="dark"`. That does not work on
  web for what re-renders alone: a scoped theme reaches only what renders together with it, and the
  rest falls back to the app theme. So the Skip panel is drawn from the palette (`skip-panel.tsx`),
  and the to-do Run card shows in the app's own theme.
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

- **One timer counts seconds:** that of the chat in the big area (`ElapsedText`). On a phone or
  tablet its ten digits are all there, and a tick tells the native animation driver which one shows.
  The driver is faster than a render, so the seconds wait for the new minute's text before they turn.
  In a browser it is a plain text.
- **Every other time speaks in minutes** (`MinutesText`, `useNow(MINUTE_MS)`): "<1m", "12m",
  "1h 04m". They turn over together with the clock and the plan gauges, so a minute costs one copy
  for all of them. The big timer's minutes turn at their own second and cost one more.
- **What blinks or breathes is not React state.** The Need you flash and the alert's edge run on the
  platform's own animations (`pulse.tsx`, `pulse.web.tsx`).

This slows the growth and does not end it. On the Android emulator an untouched board gains about 4 MB
a minute, where it gained 48 to 120 before. That is late collection and no leak: a forced collection
gave back all of it, 817 MB at the start, 820 MB after 10 minutes and 820 MB after 30 more. Hermes did
not collect by itself in those 30 minutes, which ended at 947 MB. Where it levels off over hours is not
measured.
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
  counts), `chat-side.test.ts` (which chat shows beside the question, where Close goes back to,
  the split's limits), `projects.test.ts` (membership by host and project id), `alert.test.ts` (which waits
  count as a new ask; wash, settle and touch), `gauges.test.ts` (tones at 79, 80, 94, 95; picking
  and merging windows), `todos.test.ts` (rows from the to-do fields, commands first, a failed run,
  which to-dos and which lit step the big area shows), and the startup cases in
  `navigation/host-runtime-bootstrap.test.ts`. The street, in `scene/`: `street-model.test.ts`
  (0, 1, 15 and 100 projects against the board's counts, spots, seats, signs, what is sent),
  `street-size.test.ts` (when it makes room, his own size wins), `street-crew.test.ts` (managers,
  subagents, drones), `runtime/auto.test.ts` (Auto's moves on made-up devices),
  `runtime/messages.test.ts` (bad messages from the page are ignored), `stats.test.ts` (fps, 1 %
  low, the screen's rate under a cap, touch p95), `host-model.test.ts` (warm and cold entries, a
  page that dies mid-entry or too often), `readout.test.ts` (the copied line).
- E2E: `packages/app/e2e/browser/control-board.spec.ts` seeds mock chats. At 1180×820 it opens
  the board from the rail, at 390×844 from the pill's Board button, by tapping. It takes a pick in
  one chat, types words in the other, sends once, then checks each chat got only its own lines. Two
  more cases at 1180×820: one to-do's Run and another's Skip tick their rows off; a chat that starts to
  wait while the board is open washes it and flashes Need you, and a click ends it. The round case at
  1180×820 is the whole loop: ten answers in three chats, a big Run key, the review with Take out
  and Change, READY with a failed and two finished chats, a reply, Open and back to READY, a
  project and its project page and back, one SEND. At 390×844 by tapping: the finished count
  opens READY, Mark read removes the row, a project opens, its project page's Back returns to
  the same chat with the typed answer.
- Commands, e2e: `control-board-commands.spec.ts`. A chat with three commands, one with a long
  sentence and one command, and one whose agent gave no words: at 1180×820 and 820×1180 with the
  street on, the lit key is in view with no scroll. Then a clean run ticks its step, Open chat and
  Show command, and Skip. At 390×844 by tapping: Run and Done. A chat 8 days old: its item is in the
  closed Older group, opened it has its age and keys.
- Chat beside the question, e2e: the describes in the same spec, each opening the chat with Open
  chat. 1180×820: a picture, a file and the changes open in the chat's half while the question is
  answered, Next chat moves both sides, the chat's own composer answers, Mark read, Close, SEND;
  Full chat and its Board key; a question answered from another client while its box has the cursor;
  a message the host refuses once. 1920×1080: no empty band. 820×1180: the dragged split after Close
  and a reload. 390×844 by tapping: the bar, the sheet, SEND, Full chat and back. Each case writes
  its shots to `packages/app/test-results/`.
- Chat beside the question, on a device (a web page cannot show these): tap the chat's message box
  with the soft keyboard up, the box stays visible above it and the question does not jump; tap
  "Or your own words" and type, on the phone and on a tablet both ways up: the question and the
  whole box show right above the keyboard with no empty strip, and the keys are back once it
  closes; with the phone's question down, only its bar shows down to the screen's edge; open a
  picture, press Mark up, draw and press Done, the editor stays in the chat's half and the picture
  lands in the message box; on Android press Back step by step. With the keyboard up in the message
  box tap a picture: the keyboard goes at once. Type in an answer box and answer the same question
  from another device: the keyboard stays up, the next letters land in the same box, and Close takes
  the card away. On a tablet on its side with the chat open, the words beside Next chat stay whole.
  Put the host out of reach, press SEND: the card says "Not sent" and keeps its answers.
- Street, e2e: three cases in the same spec. The runner's GPU is software, so Auto leaves the street
  off there and every other case sees the plain board. At 1180×820: Low, the first question's Take
  pick in view (also at 1280×744, a 1280×800 tablet less its system bars; the web shares out width
  differently from Android, so look there too), half by the size key stays over the next question,
  a tapped person opens their question, the first answer makes it small, the size key wins, Escape
  from full closes an open Settings first, then goes to the size before (from the app and from
  inside the page), a tap from full comes back down, the 20 s test and Copy, Off. A phone on its
  side (844×390, 844×345 for one with system bars, 667×375): the question, its Take pick, Next chat
  and SEND all in view, no street. At 390×844 by tapping: the strip, full, a tap, away and back, Off.
- Street, on a device: open the board with chats that wait, work and finished. Tap a waiting
  person: their question opens under the street. Tap a shop: its project opens. Drag the handle;
  answer a question and see the street go small, then SEND and see it come back. Type in "Or your
  own words": the street is gone while the keyboard is up. Settings → Test 20 s, wait, Settings →
  Copy, and paste the line to the agent. On Android open the full street, then Settings, and press
  Back three times: Settings closes, the street goes to the size before, the board closes. Turn a
  phone on its side: the question and Take pick show without scrolling; type in "Or your own words"
  and see the box above the keyboard, with no white typing page over the board; the same with the
  phone upright. Leave for a chat and come back: the street is there at once.
  Turn on the system's Reduce Motion: the camera stands still.
- Street, the page alone: open `runtime/html.gen.ts`'s HTML in an iframe that answers `bridgeReady`
  with an `init` message. Headless Chromium needs `--use-angle=gl-egl --ignore-gpu-blocklist` to
  draw on the real GPU.
- Mark-up pad, on an Android emulator or iPad with a debug build: have a chat's agent post a
  screenshot as a Markdown image and finish. On the board, READY shows its row with a lit Mark up.
  Tap it: the big area shows the picture with "Mark up · to <chat>". Drop a pin, type a note and
  press Android's Back three times: the note closes, the pad closes, the board closes. Open the
  board and Mark up again: the pin and its note are there. Draw a pen line, drop a pin
  with a note, tap Send to agent: "Sent to <chat>" shows, the round comes back, and the chat has
  the picture with `1: <note>`. Mark up again and tap Blank page: a white page replaces the
  picture. A finished row with no picture shows Show me; tapping it sends the screenshot ask.
- Memory, on Android: leave the board open with chats that wait and run
  `adb shell dumpsys meminfo <app id>` once a minute for 30 minutes, with developer mode off
  (`expo start --no-dev --minify`). The "Native Heap" total gains less than 5 MB a minute. To tell a
  leak from late collection, send Hermes `HeapProfiler.collectGarbage` over its debugger connection
  twice before and after an untouched stretch. The same total after both means no leak. `adb shell am
send-trim-memory` works only once per app start. `ticks.browser.test.tsx` holds what one second may render.
- Sounds: open the board, tap once, open Settings and press Play; press keys to hear the click.
- By eye: run the dev daemon and web Metro, open `/board` at 1180×820, 820×1180, 390×844 and 844×390.
