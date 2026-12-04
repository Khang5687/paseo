# Terminal drawer

Each chat has its own terminal drawer: a panel of shells that belongs to that chat, started in the chat's folder. Desktop docks it under the chat; a phone shows it as a bottom sheet. It follows VS Code's panel: toggling hides the panel but keeps the shell alive, and the panel closes when its last shell exits.

Code: `packages/app/src/terminal-drawer/`. Pure rules (tab order, snaps, the toggle) live in `model.ts` with tests in `model.test.ts`.

## Ownership lives on the host

A drawer terminal is an ordinary workspace terminal with `ownerAgentId` set to the chat. The host keeps the owner in the terminal worker's state, so it survives a daemon restart and ends with the shell. Every client sees the same drawers; the device only keeps view state (open, height, maximized, active tab, phone snap) in the persisted `terminal-drawer` store.

- `create_terminal_request` takes `ownerAgentId`. Terminal lists report it.
- `terminal.owner.set` moves a terminal between a drawer and a workspace tab. Pop-out sets the owner to `null` and opens the tab.
- Archiving a chat closes its drawer terminals.
- Workspace terminal tabs skip owned terminals (`screens/workspace/terminals/state.ts`). A drawer terminal never gets a workspace tab until it is popped out.

Gate on `server_info.features.chatTerminals`. Against an older host the header toggle is hidden and `` Ctrl+` `` does nothing, since an owner the host drops would turn every drawer terminal into a workspace tab.

`toTerminalListEntry` (`utils/terminal-list.ts`) must copy `ownerAgentId` and `createdAt`. When it dropped them, a terminal created from the drawer showed up as a workspace tab until the next list refresh.

## Focus

The drawer takes focus only when asked: opening it, adding a terminal, or tapping it. A drawer that takes focus whenever it renders steals typing from the composer on every chat switch. `` Ctrl+` `` also fires inside a focused terminal, so the same key hides the drawer and hands focus back to the composer. See [keyboard-shortcuts.md](keyboard-shortcuts.md#focus-scopes) for why the key is `` Ctrl+` `` on every platform.

## Phone sheet

The sheet has four snaps: `bar` (one line, the active terminal's last printed line), `half` (chat visible above), `full`, and `chat` (sheet hidden, a floating Terminal button brings `full` back). Only one of the Chat and Terminal buttons shows at a time. Drag the grabber between snaps; `settlePhoneDrawerDrag` picks the nearest snap or follows a flick.

On native the workspace header floats over the chat, so the pane the sheet lives in starts under the header. Snap heights come from the room below it (`PhoneDrawerSpace.topInset`, the stream top overlay inset). A full sheet that filled the pane put its tab strip and first terminal rows behind the header. Phone web has no floating header, so it never showed this; check full screen on Android or iOS.

Swipe sideways in the terminal to switch tabs. The swipe goes through `TerminalPane`'s `onSwipe`, which replaces the pane's own swipe that opens the sidebar or the explorer. Do not add a gesture around the pane for it: the terminal emulator detects its own swipes, so an outer pan fires alongside them and the panel opens too.

Phone web (`hasTouch` with `deviceScaleFactor: 2` in Chrome device emulation) paints a blank terminal. Test phone width at scale factor 1. A swipe that starts in the chat area can trigger Chrome's history navigation in emulation; start drawer swipes inside the terminal.

### The soft keyboard

Half has no room for the chat, the terminal and the keyboard at once: the terminal pane pads its bottom by the keyboard height, so a half sheet left the terminal zero rows tall behind a loading spinner. While the keyboard is up, `resolveShownPhoneDrawerSnap` shows a half sheet as the side touched last: the terminal goes full screen, or the chat keeps the screen and the terminal folds to its bar. The stored snap stays `half`, so closing the keyboard brings the split back, whichever way the keyboard opened (tapping the terminal, expanding the bar while typing in the composer). A drag with the keyboard up settles on the bar or full screen only.

The keyboard state comes from `useKeyboardShift().layoutShift`, which changes only at a keyboard motion's start and end and stays up until a closing keyboard is gone. Do not add a second keyboard listener; the terminal pane itself keeps using `useKeyboardShiftStyle` padding, the same as a workspace terminal tab.

## Run cards

A Run card whose command lands in the chat's own workspace starts its terminal in the chat's drawer (`ownerAgentId` on create), so runs never add workspace tabs. `resolveCodeRunTarget` (`code-run/target.ts`) decides it: same host and workspace as the chat, on a host with `chatTerminals`. A fence with `host=` another machine, or `cwd=` outside the chat's workspace, still opens a workspace tab, since a drawer belongs to one chat on one host.

The card's "Show in terminal" opens the drawer on that terminal (`terminal-drawer/reveal.ts`). It checks the host's terminal list first: a run terminal popped out of the drawer opens as its tab instead.

## Check it again

1. Start a dev daemon and Metro against it (see [development.md](development.md)). Create a chat with the `mock` provider.
2. Desktop: press `` Ctrl+` `` in the composer. The drawer opens in the chat's folder with the terminal focused. Type `echo alive`, press `` Ctrl+` `` twice: the same shell shows `alive`. Add a tab with +, drag the top edge, maximize, pop out (a workspace tab opens with the same shell), kill the last tab (the drawer closes).
3. Phone width 390×844: tap the terminal icon in the header. Drag the grabber up for full screen, tap Chat, tap Terminal, drag down to the bar and check its last line. With two tabs, swipe left and right in the terminal.
4. Run card: give the mock chat a reply with a shell fence (`featureValues.mockAssistantResponse`, as `e2e/browser/code-run.spec.ts` does), tap Run, then "Show in terminal". The drawer opens on the run's terminal, and the workspace tab bar gains no tab.
5. `paseo daemon stop --keep-terminals`, start the daemon again: the drawer still holds its terminals, and a popped-out terminal is still a tab.
6. Android (an emulator is enough; see [android.md](android.md) for a debug build): open the drawer at half. Tap the terminal: the keyboard opens and the sheet goes full screen below the header, with the tab strip, the Chat button, the shell prompt and the extra keys above the keyboard all visible. Close the keyboard with the extra keys' keyboard button: the half split comes back. Tap the composer: the terminal folds to its bar. With the composer keyboard still up, tap the header's terminal icon twice (hide, show): the terminal shows full screen, never a half sheet with a spinner.
