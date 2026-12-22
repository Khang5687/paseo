# Photo edit

One tap on a draft photo in the composer opens a full-screen editor. Done writes a new file and swaps it into the attachment row in place; Cancel keeps the original. Code: `packages/app/src/composer/photo-editor/`.

## Tools

| Tool            | What it does                                                                                                                                    | What Done adds                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Crop            | Crop frame and a 90° turn                                                                                                                       | —                                                                                                |
| Pen, Arrow, Box | Five colours                                                                                                                                    | —                                                                                                |
| Text            | A note on the photo; drag to move, pinch to resize                                                                                              | —                                                                                                |
| Pin             | A tap drops the next circled number and opens a note box under it; a tap on a pin reopens its note                                              | The line `N: note` in the message                                                                |
| Stamp           | Pick a word (Bigger, Smaller, Remove, Align, Spacing, Colour), tap the photo: a pin whose note is that word. The word unselects after each drop | Same as Pin                                                                                      |
| Close-up        | Draw a loop round an area (yellow by default)                                                                                                   | A full-resolution crop of that area, "Close-up of N", and the line `N: Close-up of N (attached)` |

Holding still about half a second in any tool but Crop drops a pin and starts the chat's own voice typing (`useDictation`) with a mic ring on the pin. Lifting stops it and the words become the pin's note. When the mic cannot start, or nothing was heard, the pin's note box opens instead. Done waits while a pin listens.

Pins and close-ups share one count per photo. The composer remembers where a photo's count stopped, so a second edit goes on from there. The circled number is drawn into the saved photo; the note is not, it goes only into the message. The list is added to the draft on its own paragraph, headed "Photo N" when the draft has more than one photo.

Close-ups go at the end of the attachment row, never next to their photo: inline `Image #n` tokens count attachments by position, and an insert would move later tokens to other pictures.

## Apple Pencil

- **The Pencil draws, fingers move.** The first touch from a stylus (`PointerType.STYLUS` on the gesture event) switches the editor for the rest of the session: Pencil touches mark, one finger pans and two fingers zoom the photo (up to 8×). A finger still drags the crop frame, and pinching a note in the Text tool still resizes it. Without a Pencil nothing changes, so the phone behaves as before.
- **Pressure sets the pen width.** Gesture Handler's `stylusData.pressure` (iOS force over maximum force) is stored per point as `widths` on the pen mark; a finger stroke has none.
- **Code views take Pencil loops too.** Circling lines in a diff or file view is a separate feature; see [code notes](code-notes.md).
- **Double-tap is Undo.** `modules/paseo-pencil` is a local Expo module with one zero-size view that holds a `UIPencilInteraction` (`PencilDoubleTap` in `pencil-double-tap.ios.tsx`). It ignores the tap when the iPad's double-tap setting is Off. An app binary built before the module existed has no view, and the JS side renders nothing.

## Shape

- **Native only.** The editor draws with Skia, which the app ships for native only. On web `photoEditorAvailable` is false and a tap opens the lightbox, as before.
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

Apple Pencil parts need an iPad with a Pencil and an iOS build: draw with the Pencil, then pan and pinch with fingers (they no longer draw); press lightly and firmly (the line thins and thickens); double-tap the Pencil (the last mark goes).

`adb shell input` has no multitouch, so pinch on a note needs raw events. Run `adb root`, then write two-slot `ABS_MT_*` events to `/dev/input/event2` with `sendevent`, setting `ABS_MT_PRESSURE` and `ABS_MT_TOUCH_MAJOR` on each slot or the touch is ignored. `adb root` drops `adb reverse`; add the ports again after it. `adb shell input swipe x y x y 800` holds still for the talk check.
