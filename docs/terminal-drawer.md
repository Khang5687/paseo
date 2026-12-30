# Terminal drawer

Each chat has its own terminal drawer: a panel of shells that belongs to that chat, started in the chat's folder. Desktop docks it under the chat; a phone shows it as a bottom sheet. It follows VS Code's panel: toggling hides the panel but keeps the shell alive, and the panel closes when its last shell exits.

Code: `packages/app/src/terminal-drawer/`. Pure rules (tab order, snaps, the toggle) live in `model.ts` with tests in `model.test.ts`.

## Ownership lives on the host

A drawer terminal is an ordinary workspace terminal with `ownerAgentId` set to the chat. The host keeps the owner in the terminal worker's state, so it survives a daemon restart and ends with the shell. Every client sees the same drawers; the device only keeps view state (open, height, maximized, active tab, phone snap) in the persisted `terminal-drawer` store.

- `create_terminal_request` takes `ownerAgentId`. Terminal lists report it.
- `terminal.owner.set` moves a terminal between a drawer and a workspace tab. Pop-out sets the owner to `null` and opens the tab. "Move into the chat" in the tab's menu sets it back (`move-into-chat.ts`). The host forgets which chat a terminal came from, so `pickChatForTerminal` takes the chat this device popped it out of, else the workspace's only root chat; with neither the menu has no such item. Only the device you use closes the tab; another one that had it open keeps it beside the drawer.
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

On a wide touch screen the docked drawer does the same for the terminal: with the keyboard up and the terminal touched last it covers the chat, and the split comes back when the keyboard goes. The chat never folds the terminal there. Check: `terminal-drawer/keyboard-room.browser.test.tsx`; the real keyboard needs an iPad.

The keyboard state comes from `useKeyboardOpen`, which reads `useKeyboardShift().layoutShift`, which changes only at a keyboard motion's start and end and stays up until a closing keyboard is gone. Do not add a second keyboard listener; the terminal pane itself keeps using `useKeyboardShiftStyle` padding, the same as a workspace terminal tab.

## Run cards

A Run card whose command lands in the chat's own workspace starts its terminal in the chat's drawer (`ownerAgentId` on create), so runs never add workspace tabs. `resolveCodeRunTarget` (`code-run/target.ts`) decides it: same host and workspace as the chat, on a host with `chatTerminals`. A fence with `host=` another machine, or `cwd=` outside the chat's workspace, still opens a workspace tab, since a drawer belongs to one chat on one host.

The card's "Show in terminal" opens the drawer on that terminal (`terminal-drawer/reveal.ts`). It checks the host's terminal list first: a run terminal popped out of the drawer opens as its tab instead.

**Every device shows a run.** The terminal's name carries the run: `npm test [run <block><command>-<id>]` (`packages/protocol/src/command-run.ts`). The host lists names to every device already, so this needs no protocol field and works on an old host. Show a terminal's name through `terminalNameLabel`, never raw. A card in the chat adopts a run from the list by itself; a card for another host, in Needs you or on the board looks when you open it. With no device open, a run's result waits until one opens the chat.

**The run ends with its exit line, never with Ctrl-C.** After Stop the card says "Stopping…" and keeps its controls until the shell prints the status. bash and zsh print it from the next prompt when Ctrl-C drops the rest of the typed line. An INT trap looks simpler and is wrong: with one set, the shell goes on with the lines after the killed command. dash has no prompt hook, so a stopped run there stays at "Stopping…" until you close it. Exit 130 reads "Stopped" and is not reported to a to-do as a failure. A Stop pressed before the start line shows is held until it does: a Ctrl-C that lands while the shell still reads the typed lines drops them, and no exit line ever comes.

**The start and exit lines are hidden text (SGR 8).** A capture still reads them. A renderer must draw invisible cells blank, or they show.

**Old runs close themselves.** A re-run opens a new terminal and closes the one it replaces. Each new run also closes the chat's clean runs past the newest three (`code-run/spent-runs.ts`). A terminal stays open when its run failed, when you typed in it, or when the drawer shows it.

## Tab names

`drawerTabLabels` numbers tabs that would read the same ("proj", "proj 2"). + stands outside the scrolling row, so many tabs never push it off a phone's screen.

## Check it again

1. Start a dev daemon and Metro against it (see [development.md](development.md)). Create a chat with the `mock` provider.
2. Desktop: press `` Ctrl+` `` in the composer. The drawer opens in the chat's folder with the terminal focused. Type `echo alive`, press `` Ctrl+` `` twice: the same shell shows `alive`. Add a tab with +, drag the top edge, maximize, pop out (a workspace tab opens with the same shell), kill the last tab (the drawer closes).
3. Phone width 390×844: tap the terminal icon in the header. Drag the grabber up for full screen, tap Chat, tap Terminal, drag down to the bar and check its last line. With two tabs, swipe left and right in the terminal.
4. Run card: give the mock chat a reply with a shell fence (`featureValues.mockAssistantResponse`, as `e2e/browser/code-run.spec.ts` does), tap Run, then "Show in terminal". The drawer opens on the run's terminal with `$ <command>` and its output, no helper lines, and the workspace tab bar gains no tab. Open the chat on a second device: the same card is there. Run `sleep 60` and press X: it asks first. Pop the terminal out, then choose "Move into the chat" in its tab menu.
5. `paseo daemon stop --keep-terminals`, start the daemon again: the drawer still holds its terminals, and a popped-out terminal is still a tab.
6. Android (an emulator is enough; see [android.md](android.md) for a debug build): open the drawer at half. Tap the terminal: the keyboard opens and the sheet goes full screen below the header, with the tab strip, the Chat button, the shell prompt and the extra keys above the keyboard all visible. Close the keyboard with the extra keys' keyboard button: the half split comes back. Tap the composer: the terminal folds to its bar. With the composer keyboard still up, tap the header's terminal icon twice (hide, show): the terminal shows full screen, never a half sheet with a spinner.
