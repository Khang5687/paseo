# Control board

`/board` is a full-screen page for an iPad on the desk or a phone in the hand: one waiting chat at
a time in a big area, a rail with what comes next and what is running, and one SEND key that sends
every answer you set. It shows the same chats as [Needs you](needs-you.md) and answers through the
same answer store, so the two pages always agree.

Code: `packages/app/src/control-board/`. The route is `packages/app/src/app/board.tsx`.

## What is on it

- **Big area.** The chat in focus: its crumb, host, question lamps, how long it has waited, its
  permission boxes, the commands sentence, or the "asks in its reply" line with a lit Open chat.
  Then one card per open ❓ question: the agent's pick on a lit Take pick key, or your own words
  and Set. An answered card folds to one green line with Change.
- **Footer of the big area.** All picks (this chat), All picks, all chats (a 1 s hold, so a brush
  never answers everything), and Next chat.
- **Rail.** Two counts (Need you, Working), To do, Next up (tap a row to focus that chat) and
  Running now. On a tall iPad To do spans the width above Next up and Running now.
- **Strip.** Back, the clock, the plan-limit gauges two by two, the running script, then Settings,
  New chat and SEND. A tall iPad has no room for one row: the keys share Back's row and the gauges
  and script take a row under it. A phone puts Back, Settings and the clock in a top bar, the
  gauges and script in a panel under the counts, and New chat with SEND in the bottom bar.

With nothing waiting the big area shows a large clock, the date, the gauges and the running script
sized up, and "Nothing needs you"; the strip leaves the gauges and script out then.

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

The owner's [to-dos](owner-todos.md) from every chat, the ones naming a command first. A row has
the item, its host and chat, the first command's first line, and Run keys, one per command. Run
keys show only for hosts with `features.ownerTodoCommands`, since only they take the run report
that ticks a row off. Done is always there.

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

The Settings key opens a panel. Saved per device in app settings (`controlBoard`):

| Setting      | Values            | Default |
| ------------ | ----------------- | ------- |
| Sound        | on, off           | on      |
| Key click    | on, off           | on      |
| Volume       | low, medium, high | medium  |
| Settle after | 3 min, 20 s       | 3 min   |

Sound off silences the chime and the click; Key click off drops the click and the haptic tick.
Play sounds the chime at the chosen volume even with Sound off.

## Rules

- **Focus.** The oldest waiting chat is in focus unless you picked one in Next up. Next chat walks
  the list and wraps.
- **SEND hides what it sent.** A sent question leaves the board at once, before the host closes it,
  so a chat whose questions were all sent drops out and a skipped card stays. The hidden set prunes
  itself when the host closes the question. Send itself is Needs you's
  (`needs-you/send-every-chat.ts`): the same message per agent, the same toasts.
- **Half answers are shared.** The board writes the same half answer as Needs you and the chat's
  cards. Type on the board and Needs you shows it; the reverse too. Files stay on Needs you and in
  the chat: board cards have no attach.
- **Toasts stay clear of the timer and SEND.** App toasts sit at the top. With a chat in the big
  area the board registers its head as toast chrome, so a toast drops to just under the head with
  the wait timer. SEND is at the bottom on every layout.
- **New chat** opens `/new`.
- **No app chrome.** `/board` is left out of `shouldShowAppChrome` in `app/_layout.tsx`: no
  sidebar, no keyboard shortcuts. Back leaves: it goes back, or to the host's root when the app
  opened straight onto the board.
- **Dark in both themes.** The board uses its own palette (`board-colors.ts`). Lit keys and asking
  lamps take `theme.colors.signature`. Shared parts that read the theme (the permission card, the
  text field) sit inside `ScopedTheme name="dark"`. The to-do Run card does not: on web a scoped
  theme reaches only what renders together with it, and the card re-renders alone as its output
  streams, so part of it would fall back to the app theme. It shows in the app's own theme.
- **Touch first.** Tap and hold only. Keycaps draw their own press (the cap sinks), so they use a
  raw `Pressable` with a lint exception; haptics only behind `supportsTouchHaptics`.

## Start in board mode

Settings → General → "Start in board mode" (`startInBoard`). On start, once settings load and a
host exists, the index route opens `/board` (`resolveIndexStartupRoute` in
`navigation/host-runtime-bootstrap.ts`). While this is on, the board keeps the screen awake
(`useBoardKeepAwake`, expo-keep-awake tag `paseo-control-board`).

## Ways in

The Board key on the desktop project rail, above Needs you, and the Board chip at the left of the
phone's chip rows, as high as both lines. Taps on the page record as `screen_board`.

## Check route

- Unit, in `packages/app/src/control-board/`: `model.test.ts` (queue order, Next chat, SEND count,
  what SEND hides, All picks, working chats, timers), `alert.test.ts` (which waits count as a new
  ask; wash, settle and touch), `gauges.test.ts` (tones at 79, 80, 94, 95; picking and merging
  windows), `todos.test.ts` (rows from the to-do fields, commands first, a failed run), and the
  startup cases in `navigation/host-runtime-bootstrap.test.ts`.
- E2E: `packages/app/e2e/browser/control-board.spec.ts` seeds mock chats. At 1180×820 it opens
  the board from the rail, at 390×844 from the chip, by tapping; it takes a pick in one chat, types
  words in the other, sends once, then checks each chat got only its own lines. Two more cases at
  1180×820: a to-do's Run runs its command and the row ticks off; a chat that starts to wait while
  the board is open washes it and flashes Need you, and a click ends it.
- Sounds: open the board, tap once, open Settings and press Play; press keys to hear the click.
- By eye: run the dev daemon and web Metro, open `/board` at 1180×820, 820×1180 and 390×844.
