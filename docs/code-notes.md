# Code notes

Circle lines in a diff or a file's Source view, write a note, and the lines go into the chat's message box as a review note for the agent. Code: `packages/app/src/code-note/`.

## How lines are picked

- **The Pencil circles, fingers scroll.** `CodeCircleLayer` (`circle-layer.native.tsx`) sits over the scroll view with two Gesture Handler pans in a race. The Pencil pan fails on any touch that is not `PointerType.STYLUS`, and needs 3 points of movement, so a Pencil tap still reaches the line under it (a review comment in Changes). An active Gesture Handler pan holds the scroll view still, so a loop does not scroll the code. The pans' callbacks are worklets: `fail()` called from JS does nothing, and a pan that never fails takes every finger that wants to scroll.
- **The touch path is a held line number.** A finger pressed on the line numbers for 500 ms and dragged picks from that line to the line under the finger; dragging back lets lines go again. The red band is drawn from the picked lines, not from the finger, so what is red is what the note gets. It starts only on the line numbers: a held finger on the code is the file view's text selection. 500 ms is the diff's tap limit, so a short tap still opens a review comment and never a note.
- **A loop takes the lines it goes round.** A line counts when the loop covers its middle, so the loop's edges may graze the lines above and below. Rules: `rowsInBand` in `model.ts`.
- **One file per note.** A loop across two files in a diff keeps the file most of its lines belong to.
- **The file view measures its rows.** Its `FlatList` claims 20 px rows (`getItemLayout`), but a wrapped line is taller, so each cell records where it really sits (`MeasuredSourceCell`). Only rows on screen have a box, which is all a loop can reach.

## What the agent gets

````
src/auth/login.ts lines 40-46:
this check runs twice
```ts
...the circled lines...
```
````

- Diffs use a `diff` fence with `+`, `-` and space prefixes. A removed line carries its old number; the heading names the new file's lines, or "removed lines" when only removed lines were circled.
- More than 40 lines go in as `… N more lines`.
- The note is added to the end of the draft of the chat a file would attach to (`resolveFocusedChatTarget`), a blank line after what is there, and that chat is shown. It is not sent: several notes stack until Send.
- It is plain text, not a review attachment: a review comment is one line of the working diff, and a file view has no review store.

## Limits

- **Native only.** The diff and file views on web and desktop are separate surfaces; circling there is not built.
- Tool-call diffs in a chat (`DiffViewer`) have no circling.

## Check route

Needs an Android emulator with a debug build (`docs/android.md`), a test daemon, and a workspace with uncommitted changes and an open chat.

1. Open Changes, show a file's diff. Press a line number, hold still for half a second, drag down three lines, lift. A red band covers whole lines, down to the one under the finger; "Note on these lines" opens with the path and exactly the red lines. Drag down five lines and back up two: the band and the note hold the shorter set.
2. Type `this check runs twice`, tap Add to message. The chat shows; its message box ends with `<path> lines A-C:`, the note and a `diff` fence. Nothing is sent.
3. Open a file from the tree (Source view) in a tab beside the chat, so the chat is hidden, and do the same on two lines. The message box now holds both notes, a blank line apart, before you type anything.
4. Swipe the diff and the file with a finger, on the code and on the line numbers: they scroll, no note opens. Tap a diff line: the review comment opens, no note.
5. On a landscape tablet, tap the note so the keyboard opens: at least two rows of the note and both buttons show above it.
6. On the same tablet, tap a diff line low in the Changes view: the diff scrolls until the review comment box, with Cancel and Comment, sits above the keyboard. Do it on the last line of the last file too. Scroll away and type: the diff stays where you put it.

`adb shell input swipe` moves at once, which fails the hold. Hold first: `adb shell input motionevent DOWN x y`, wait a second, then `adb shell input motionevent MOVE x y2` and `adb shell input motionevent UP x y2`.

The Pencil part needs an iPad with a Pencil and an iOS build: draw a loop round some lines (the red line shows, the code does not scroll), tap a line with the Pencil (the review comment opens).
