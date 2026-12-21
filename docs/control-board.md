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
- **Rail.** Two counts (Need you, Working), Next up (tap a row to focus that chat) and Running now.
- **Strip.** Back, the clock and SEND. A phone puts Back and the clock in a top bar and SEND in a
  bottom bar.

With nothing waiting the big area shows a large clock, the date and "Nothing needs you".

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
- **No app chrome.** `/board` is left out of `shouldShowAppChrome` in `app/_layout.tsx`: no
  sidebar, no keyboard shortcuts. Back leaves: it goes back, or to the host's root when the app
  opened straight onto the board.
- **Dark in both themes.** The board uses its own palette (`board-colors.ts`). Lit keys and asking
  lamps take `theme.colors.signature`. Shared parts that read the theme (the permission card, the
  text field) sit inside `ScopedTheme name="dark"`.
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

- Unit: `packages/app/src/control-board/model.test.ts` (queue order, Next chat, SEND count, what
  SEND hides, All picks, working chats, timers) and the startup cases in
  `navigation/host-runtime-bootstrap.test.ts`.
- E2E: `packages/app/e2e/browser/control-board.spec.ts` seeds two mock chats with ❓ replies. At
  1180×820 it opens the board from the rail, at 390×844 from the chip, by tapping; it takes a pick
  in one chat, types words in the other, sends once, then checks the answered chat left the board,
  the skipped card stayed and each chat got only its own lines.
- By eye: run the dev daemon and web Metro, open `/board` at 1180×820, 820×1180 and 390×844.
