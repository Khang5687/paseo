# Photo edit

One tap on a draft photo in the composer opens a full-screen editor. Done writes a new file and swaps it into the attachment row in place; Cancel keeps the original. The same editor marks up an agent's picture (see Agent pictures). Code: `packages/app/src/composer/photo-editor/`, and `packages/app/src/markup/` for everything outside the composer.

## Tools

| Tool            | What it does                                                                                                                                    | What Done adds                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Crop            | Crop frame and a 90° turn                                                                                                                       | —                                                                                                |
| Pen, Arrow, Box | Five colours                                                                                                                                    | —                                                                                                |
| Text            | A note on the photo; drag to move, pinch to resize                                                                                              | —                                                                                                |
| Pin             | A tap drops the next circled number and opens a note box beside it; a tap on a pin reopens its note                                             | The line `N: note` in the message                                                                |
| Stamp           | Pick a word (Bigger, Smaller, Remove, Align, Spacing, Colour), tap the photo: a pin whose note is that word. The word unselects after each drop | Same as Pin                                                                                      |
| Close-up        | Draw a loop round an area (yellow by default)                                                                                                   | A full-resolution crop of that area, "Close-up of N", and the line `N: Close-up of N (attached)` |

Holding still about half a second in any tool but Crop drops a pin and starts the chat's own voice typing (`useDictation`) with a mic ring on the pin. Lifting stops it and the words become the pin's note. When the mic cannot start, or nothing was heard, the pin's note box opens instead. Done waits while a pin listens.

Pins and close-ups share one count per photo. The numbers a photo has are kept on the device (`markup/store.ts`), so a second edit goes on from there, after an app restart too. The circled number is drawn into the saved photo; the note is not, it goes only into the message. The list is added to the draft on its own paragraph, headed "Photo N" when the draft has more than one photo.

Cancel, Close and Android's Back close an open note or text box first and keep its words (`nextLeaveStep` in `model.ts`). Then they ask before throwing a drawing away, unless the caller keeps it (`keptDrawing`), as the [control board's pad](control-board.md#mark-up-pad) does.

Close-ups go at the end of the attachment row, never next to their photo: inline `Image #n` tokens count attachments by position, and an insert would move later tokens to other pictures.

## Agent pictures

- **Mark up.** Tapping a picture in an agent's reply always opens it big: pinch or double-tap to zoom, drag to move. A Mark up button sits under it, and Compare beside it when the picture has a partner (see Before and after). Mark up copies the picture into this device's attachment store (`markup/copy-image.ts`) and opens the editor on the copy. Done puts the marked picture at the end of that chat's message box with its `N: note` list, unsent, so you add words before sending. It works with the chat off screen (a notification tap can switch chats under the open editor): it writes the draft store through `agentComposer`, the same way hidden-chat owner drafts land. To check it: drop a pin with a note, open another chat with `paseo://h/<server>/agent/<id>`, tap Done, go back, type a letter. The note must still be there.
- **One editor for the app.** `MarkUpHost` is mounted once at the root. The big view closes first and the editor opens about 350 ms later, because iOS cannot show a modal while another is still leaving.
- **A chat in half a screen keeps its pictures in its half.** Wrap it in `PictureStage` (`components/picture-stage.tsx`) with its own `MarkUpHost stage={…}`: the big view with its comparison, and the editor then draw over that half as plain views instead of modals, with no wait between them. The [control board](control-board.md#chat-beside-the-question) does this.
- **Show me.** When the agent has stopped and its last item is a reply, the message box's `+` menu has Show me, between Send original size and Add issue or PR. It sends "Take a screenshot of what you built and send it. Show it in your reply as a Markdown image." at once, adds a request for the same screen at the same size when you sent that chat a marked photo in the last day, and leaves what you typed in the box. It is in the menu and not on the line above the box because a stray tap there sent the message, and because that line's room belongs to what the chat waits on. Its place in the menu is on purpose: a phone draws the last rows where the `+` button was, so a slow second tap on `+` would send it from there, and next to Add image a near miss would. It goes away once anything is sent. The first picture in a reply written after the ask opens in the editor by itself, and of a named pair the after. The ask lives in memory only, so after an app restart the picture still shows but does not open by itself.
- Pictures outside a chat (changelog, plugin pages) have no chat to go to and get no button; web has no editor and gets none either. Show me opens only a picture read from the host (a file path in the Markdown image), not an `https` one.

## Keyboard

While a note is typed, the option row and the tools sit on the keyboard, and the photo slides up only as far as the pin needs to stay in view; it does not refit, so its size and zoom hold. The note box goes under a pin in the upper half of what is left and over one in the lower half. The control board's pad ends above the window's bottom, so the editor measures that space and lets the keyboard fill it first (`bottomClearance`). The tool rows take a tap while the keyboard is up: the first tap picks the tool, saves the note and closes the keyboard.

A container may also give up its own height for the keyboard, as the board's chat half does. The canvas then gets shorter, and the photo would be fitted again to a sliver; `heldArea` keeps the size it had until the keyboard is gone. This works in any container, with nothing to pass in.

An inline editor lies over other inputs in the same window. When Android removes an input that has the focus, it gives the focus to the window's first input, and the keyboard stays up for that one: the message box hidden under the editor. So the editor closes the keyboard and drops the focus itself whenever it closes a box, and when it opens (`use-box-keyboard.ts`). It does not when the box lost the focus to an input you tapped, such as the answer beside the chat.

## After you send

- **Marked photos are kept on the device.** The host's timeline does not know which photo carried which pins, so `markup/store.ts` keeps each marked photo's numbered notes by attachment id (newest 200). Sending adds the chat and the time. A photo edited twice keeps the first edit's numbers.
- **Checklist.** Under your message, a row of numbered chips: a tick when the agent's reply says that number is done, a purple dot when it says it needs you, nothing while the agent has not said. `markup/checklist.ts` reads "1 done", "2: fixed", "Pin 3 needs you", "Done: 1, 2", "✅ 1" and close forms; a number said twice takes the last one. The reply is every agent message up to your next message. The chips sit under the message, not on the thumbnail: message thumbnails are about 26 px, too small for marks.

## Before and after

Compare in the big view puts two pictures in one frame with one zoom. It shows only for a real pair (`markup/pair.ts`):

- **A pair the agent names**, in one reply: `![Before](old.png)` and `![After](new.png)`. Several pairs carry a name: `![Before: cart](…)` and `![After: cart](…)`. A name may come twice when each After stands right behind its Before; in any other order nothing pairs. This works on web too.
- **Your marked photo**, when no pair is named: the newest one you sent that chat in the 24 hours before the reply, with the same shape (within 1%) as the picture. Its label is "Your shot" and the time. A photo of another shape is of another screen, so it never pairs.

Slide shows both pictures split by a line, with the handle over the zoom so it never leaves the screen. Flip shows one at a time and swaps on a tap or the space bar; differences then jump out. It names both and dims the one you do not see. A double tap does not zoom there, because fast tapping is how Flip is used. Both draws them side by side, or one above the other on a phone, and moves them together. Two shapes have no Slide: laid over each other they would line up wrong. A phone gets Both only for two shapes, since half a phone is too small to see a change in. The last way picked is kept on the device.

## Apple Pencil

- **The Pencil draws, fingers move.** The first touch from a stylus (`PointerType.STYLUS` on the gesture event) switches the editor for the rest of the session: Pencil touches mark, one finger pans and two fingers zoom the photo (up to 8×). A finger still drags the crop frame, and pinching a note in the Text tool still resizes it. Without a Pencil nothing changes, so the phone behaves as before.
- **Pressure sets the pen width.** Gesture Handler's `stylusData.pressure` (iOS force over maximum force) is stored per point as `widths` on the pen mark; a finger stroke has none.
- **Code views take Pencil loops too.** Circling lines in a diff or file view is a separate feature; see [code notes](code-notes.md).
- **Double-tap is Undo.** `modules/paseo-pencil` is a local Expo module with one zero-size view that holds a `UIPencilInteraction` (`PencilDoubleTap` in `pencil-double-tap.ios.tsx`). It ignores the tap when the iPad's double-tap setting is Off. An app binary built before the module existed has no view, and the JS side renders nothing.

## Shape

- **Native only.** The editor draws with Skia, which the app ships for native only. On web `photoEditorAvailable` is false: a tap opens the lightbox, with Compare for a named pair, and there is no Mark up or Show me.
- **Only `native-file` photos open the editor.** `openImage` in `packages/app/src/composer/index.tsx` sends every other storage type to the lightbox.
- **Marks live in shown pixels.** Every point, box, note, pin and loop is stored in the photo's rotated ("shown") pixel space, so a 90° turn rotates the view, not the marks. `paintPhoto` in `paint.native.ts` draws both the screen and the saved file, so they cannot drift apart. Zoom only changes the viewport; marks drawn zoomed in are stored the same way.
- **The saved file is upright.** The editor reads EXIF orientation once and bakes it in; Skia writes no EXIF, so the new file needs none.
- **Size cap.** The output keeps the photo's own pixel size, up to 8192 px a side and 40 MP. PNG stays PNG; everything else becomes JPEG at quality 92. A close-up is cut at one photo pixel per shown pixel from the loop's bounds plus a margin, inside the crop, with every mark but the loops.
- **The edit is a plain image.** The send-time downscale (2000 px long side, `attachments/image-downscale.ts`) and the "Send original size" switch apply to it and to each close-up like any other picture, so a close-up of a small area arrives sharper than the same area of the whole photo. The original file is deleted after the swap.

## Check route

Needs an Android emulator with a debug build (`docs/android.md`) and a test daemon.

1. Attach a photo from the composer's attach menu, tap its thumbnail. The editor opens with "Photo 1" in the top bar.
2. Draw with Pen, Arrow and Box, add a note with Text, turn it 90° in Crop and drag a corner. Done. The thumbnail changes in place and keeps its `#1` label.
3. Edit again: Pin, tap twice and type a note into the first box; Stamp, pick Bigger and tap; Close-up, draw a loop. Done. The row gains "Close-up of 4" at the end and the draft gets `1: <note>`, `2:`, `3: Bigger`, `4: Close-up of 4 (attached)`. Edit the photo a third time and drop a pin: it is 5.
4. Hold a finger still on the photo: a pin drops, the mic ring shows "Listening…". Speak, lift: the words land in that pin's note.
5. Edit again, draw, Cancel. "Throw away your edits on this photo?" appears; Throw away keeps the original.
6. With "Send original size" on, send it to a `mock` provider agent. The file in `$PASEO_HOME/uploads/<date>/` keeps the edited photo's full pixel size; with the switch off it is downscaled.
7. Edit again: Pin, tap low on the photo. The keyboard opens, the pin and its note box stay above it, and the option row and tools sit right on it. Tap Box: the note is saved, the keyboard goes and Box is on, with one tap. Do the same in the control board's Mark up pad and over a chat opened on the board, on a tablet on its side: the photo keeps its size while you type, and after the tap on Box nothing you type reaches the chat's message box.

Agent pictures, from a chat with an agent that can post a picture (ask it to "send a screenshot as a Markdown image"):

8. Tap the picture: Mark up shows under it. Tap Mark up, drop a pin with a note, Done. The message box holds the picture and `1: <note>`, nothing is sent.
9. Send it. Ask the agent to answer "1 done". The chip ① gets a tick. With "1 needs you" it gets a purple dot.
10. Ask for a new screenshot of the same screen. Tap it: it opens big. Pinch it, double-tap it. Tap Compare: your shot is on the left of the line. Pinch, then drag the handle both ways: the zoom holds. Tap Flip, then the picture: it swaps in the same place. Ask for a picture of another shape: it has no Compare. Ask for "Before" and "After" as two Markdown images of different sizes: Compare offers Flip and Both.
11. Type half a sentence and do not send it. When the agent is done, tap `+`, then Show me. The message "Take a screenshot…" is sent, your half sentence stays in the box, and the reply's picture opens in the editor by itself. Open `+` while the agent works: Show me is not there. When the agent is done again, tap `+` twice on the same spot, about half a second apart: nothing is sent.

Apple Pencil parts need an iPad with a Pencil and an iOS build: draw with the Pencil, then pan and pinch with fingers (they no longer draw); press lightly and firmly (the line thins and thickens); double-tap the Pencil (the last mark goes).

`adb shell input` has no multitouch, so pinch on a note needs raw events. Run `adb root`, then write two-slot `ABS_MT_*` events to `/dev/input/event2` with `sendevent`, setting `ABS_MT_PRESSURE` and `ABS_MT_TOUCH_MAJOR` on each slot or the touch is ignored. `adb root` drops `adb reverse`; add the ports again after it. `adb shell input swipe x y x y 800` holds still for the talk check.

`packages/app/e2e/browser/before-after.spec.ts` checks Compare in the web app.
