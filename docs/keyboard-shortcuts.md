# Keyboard Shortcuts

Actions live in `@/actions`; keybindings live in `@/keyboard` (importing `@/actions`).

## Registration Rules

- Never give a surface-owned core action a declining `run`: any action with `run` counts as available and reserves chord first steps.
- Never rename shipped binding ids (user overrides key off them, even when default combos change).
- Never register Backspace (breaks text deletion).
- Changes to the native keyboard module require a native rebuild, not an OTA JS update.
- Bindings sharing editing keys (for example Cmd/Ctrl+Z) declare `when: { editable: false }`.
- Retain the sidebar's filtered workspace model while keyboard navigation is active, even when the panel is hidden, or number shortcuts have no targets.

## iOS Hardware Keys & Pre-Typing Claims

The iOS press stream reaches JS after the focused text control types. Only keys a text control would type are pre-claimed with `UIKeyCommand` (composer Return, top overlay Enter/arrows, active Shift/Option shortcuts). Never claim Cmd or Ctrl combos on iOS.

Register composer Return on every iOS device (only physical keys trigger `UIKeyCommand`; ignore idiom and `GCKeyboard`).

## Hardware QA Traps

- **iOS Simulator:** reserves Cmd+K (HID 184), Cmd+1–4, Cmd+Shift+A, and Cmd+comma. Keep `Send Keyboard Input to Device` off. Simulator exposes virtual `GCKeyboard` even when off (test absence on a physical iPhone). Use AppleScript key codes for digits (for example `25` for `9`).
- **Xcode 27.2 Device Hub:** focus the device view with a real `CGEvent` click; send both steps of a chord in one AppleScript `tell` block (chords expire after 1.5 s).
- **Android debug builds:** Expo dev menu reads unmodified R, P, and I on key-up. Set `keyCommandsEnabled` to `false` in `expo.modules.devmenu.sharedpreferences` before QA.

## Android Modals & Terminals

- Android modals have separate windows; observe them via `ExtraWindowEventListener` and deduplicate nested forwarding without retaining recycled `KeyEvent`s.
- Consume overlay-owned key-downs through key-up so closing a modal on Escape does not close a second layer.
- Terminal arrows stay claimed while the terminal input (`nativeID`) has focus to stop DPAD focus search while preserving IME composition spans.

## Overlay Layers & GPUI

- Capture a global overlay's layer in state for its opening lifetime. React Compiler can discard memo caches, letting an open modal rise above its own children and create competing focus traps.
- GPUI uses the `every-shortcut` claim policy so native views that read all keys (terminals) leave bound shortcuts unclaimed.

## In the fork

### Actions a screen owns

The app shell also mounts handlers for actions a screen owns, in no scope, so the screen's own handler comes first and an open overlay keeps the key. "Focus message input" is one: on a tab without a message box it opens the workspace's chat ([`message-box.ts`](../packages/app/src/core-actions/internal/message-box.ts)). Code that only hands focus back must not dispatch that action, or it moves the user to another tab; it calls `returnFocusToMessageBox`.

### Bindings that run once

A binding with `repeat: false` runs once per press. While the key stays down after it ran, the registry swallows the repeats, also when the press moved the focus into a text. Without that, holding Option+J in a browser on a Mac types "∆".

### Digit groups

Three bindings share the digit keys, one per modifier set:

| Jump                                                                                             | Mac desktop | Windows/Linux desktop | Web           |
| ------------------------------------------------------------------------------------------------ | ----------- | --------------------- | ------------- |
| Nth project in the [project strip](sidebar-project-strip.md), reopening its last chat on desktop | Cmd+1-9     | Ctrl+1-9              | Alt+1-9       |
| Nth sidebar row                                                                                  | Cmd+Alt+1-9 | Ctrl+Alt+1-9          | Ctrl+Alt+1-9  |
| Nth tab                                                                                          | Ctrl+1-9    | Alt+1-9               | Alt+Shift+1-9 |

Projects take the plainest chord because there are few of them and their order is stable; rows shift as agents start and finish. Web cannot use Cmd/Ctrl+digit, since the browser owns its tab keys.

Holding a group's modifiers shows that group's number badges, and only that group's. `resolveShortcutBadgeTarget` matches the held set exactly, so Cmd shows project numbers and Cmd+Alt shows row numbers. The badges read the effective bindings, so a rebind moves them too; a binding with a fixed digit, a second chord step, or no modifier shows none.

Windows reports AltGr as Ctrl+Alt, so AltGr+7 on a German layout arrives as Ctrl+Alt+7 with `key` `{`. A digit binding on non-Mac does not match Ctrl+Alt when `key` is a character other than a digit, which leaves AltGr text to the input and keeps the row jump on layouts where Ctrl+Alt+7 still reports `7`.

### Jump keys

| Jump                                      | Mac desktop              | Windows/Linux desktop    | Web                  |
| ----------------------------------------- | ------------------------ | ------------------------ | -------------------- |
| Switch recent workspace (Shift goes back) | Ctrl+Tab, Ctrl+Shift+Tab | Ctrl+Tab, Ctrl+Shift+Tab | Alt+\`, Alt+Shift+\` |
| Go to what waits for me, in any project   | Cmd+J                    | Ctrl+J                   | Alt+J                |

The switcher (`packages/app/src/workspace-switcher`) works from terminal focus too; web uses Alt+\` because the browser owns Ctrl+Tab. A quick tap opens the previous workspace, holding shows the list, and releasing the modifier opens the pick. Web uses Alt+J because the browser owns Cmd/Ctrl+J for downloads. Ctrl+J is off in the terminal, where it types a newline. New terminal is Ctrl+Shift+\` on every platform, because upstream's Cmd/Ctrl+J is taken here.

Cmd+J also puts the keyboard where you answer: on the permission or plan box, or in the first open question's field (`packages/app/src/waiting-focus`). In a chat that waits itself, the first press goes to its own box, the next presses to the other chats of its workspace that wait, then to the next workspace. A chat that waits for a command has no box, so there the message box takes the keyboard. The box takes the focus, never its Allow button, so an Enter you still hold answers nothing; Tab goes on to the buttons. A key you type or a click before the box shows cancels the move. The Command Center lists the same action while a chat waits. iOS and Android have no focus to give a box: there the chat opens and its questions panel with it.

Find in the open chat (`paseo/agent.find`) is Cmd+F on Apple devices and Ctrl+F elsewhere, on a hardware keyboard too. It runs in the chat of the focused pane. A focused terminal, a browser pane and a file tab have their own Find on that key, so its binding leaves out the `terminal` and `browser` focus scopes and its handler is off while another tab of the main panes has the focus. Ctrl+F on a Mac or an iPad moves the text caret, so nothing binds it there.

The tab docked in the Explorer sidebar counts as focused together with the main pane's. With a chat in both, the one that mounted first opens Find, wherever you clicked last. With a chat in one and a file in the other, the chat takes the key.

The control board runs no shortcuts. In a browser and in the desktop app its chat listens for the default key itself (`useChatFindShortcutOutsideShell`), so a changed key does not apply there.

Screenshot with plain background (Cmd+Shift+2) exists only in the Mac desktop app; see [Screenshots with a plain background](skins.md#screenshots-with-a-plain-background).

### Focus after an overlay closes

On the web the keyboard goes back to where it was when the overlay opened. That place is often gone:
the menu row that opened a dialog closed with its menu. Then the open chat's message box takes it, on a
fine pointer only (`packages/app/src/keyboard/focus-return.ts`). `confirmDialog` does the same after a
No; after a Yes the thing he agreed to decides. An overlay with a `restoreFocusRef`, such as a menu and
its trigger, returns there or nowhere. The message box is a stand-in until he types or clicks: a
terminal that opens meanwhile takes the keyboard from it.

### Focus scopes

While the composer's `/` or `@` list is open, the composer's handler closes the list instead.

A focused terminal keeps its keys, with one exception: `` Ctrl+` ``, the terminal drawer toggle on every platform, fires there too, so the same key hides the drawer and returns focus to the composer ([terminal-drawer.md](terminal-drawer.md)). It is VS Code's Toggle Terminal key. It used to be a second key for the Explorer sidebar, which keeps Cmd+E and Ctrl+E. Ctrl+J was not an option: it is "next waiting" and a terminal newline.
