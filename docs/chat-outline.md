# Chat outline and "Your messages"

A way to see the messages you sent in a long chat and to go to one. `packages/app/src/agent-stream/chat-outline/`.

## What shows where

| Pane                                                            | What you get                                                                                             |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Web and desktop, 918 px or wider                                | Lines in a gutter at the left. Pointing opens the numbered list (`rail.web.tsx`, `outline-list.web.tsx`) |
| Phone, and any narrower touch pane                              | Nothing at rest. While the chat moves, a handle shows above the arrow to the end (`handle.tsx`)          |
| iPad and tablet, with an empty margin of 44 pt left of the text | The desktop's lines in that margin (`lines.tsx`)                                                         |
| Everywhere                                                      | "Your messages" in the chat menu, which opens the same list                                              |

The handle: a tap opens the list, a drag runs through your messages, letting go jumps. Moving the finger 72 pt away from the handle gives small steps, so each message of a chat of hundreds can be reached. Lines: a tap opens the list beside them, a drag does the same as on the handle, and a trackpad opens the list by pointing.

After a jump from the end of the chat the arrow is the way back. From anywhere else a Back button stands beside the arrow until you use it or reach the end. It keeps the first place through a run of jumps. The apps go back to the exact line. The web goes back to the start of the message you were in.

The setting "Chat outline" hides the lines and the handle. The menu row stays.

## Rules

- **Scripts are not your messages.** A message whose text starts with `<system-agent-home` or `[agent-watchdog]` came from a script. The host has the same rule (`SCRIPT_MESSAGE` in `agent-manager.ts`); keep the two alike. The list leaves them out until you press Scripts. A number is the message's place among all of them, as on the desktop, so it does not change with that button. Messages from other agents are tool calls and are never in the index.
- **The index is asked for late.** `agent.timeline.list_prompts` makes the host read the whole chat and can take seconds. `PromptIndex` asks when the handle first shows or the list opens, or a second after a chat with lines opens. It keeps the answer for the last 20 chats, and asks again only when messages can be missing between the answer and the loaded rows. Loaded messages show at once, without a number until it is known. Loaded rows can have a hole: a jump far back loads its own stretch (`retainedRanges` on the timeline cursor), so "nothing older" alone does not mean the whole chat is there.
- **The sheet moves by its handle alone** (`bodyMovesSheet={false}`). Otherwise the sheet library holds a list at its top until the sheet is at its tallest, and this one opens at the message you are at.
- **No work per scroll frame.** The list reports the row under the header, and only a new row reaches the handle. It renders when the message changes.
- **The handle must not take other touches.** Its drag starts only on a move up or down, so a sideways swipe still opens the panels. It stands away from the screen edge, where Android's Back swipe starts.
- **No `Pressable` on the handle or the lines.** On Android it cancels the drag when the finger rests before it moves. The tap is a gesture beside the drag (`use-scrub.ts`).
- **Being at the end forgets Back only after a moment.** A jump can touch the end while its rows get their height.
- **The list grows under a drag.** A drag keeps the messages it began with (`ScrubPick`), so a late index does not change what the finger is on.

## Check route

1. Open a chat with more than 40 of your own messages on a phone, or in the web app at 390×844. Nothing shows at the right.
2. Scroll up. The handle shows above the arrow and leaves about two seconds after you stop.
3. Drag it to the top. The bubble names each message. Let go: the chat goes to that message, also when it was not loaded.
4. Press Back beside the arrow. You are where you were (on the web: at the start of that message).
5. Chat menu, Your messages. The message you are at is marked. Scripts adds the scripts' messages.
6. On a tablet 1180 pt wide with the sidebar closed, the lines stand left of the text. Tap them: the list opens beside them.

`packages/app/e2e/browser/chat-outline.spec.ts` runs steps 1 to 5 in a browser. The lines on a tablet, the buzz and the real touches need a device or an emulator.
