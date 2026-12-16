# Photo edit

One tap on a draft photo in the composer opens a full-screen editor: crop with a 90° turn, pen, arrow, box, text, five colours, Undo. Done writes a new file and swaps it into the attachment row in place; Cancel keeps the original. Code: `packages/app/src/composer/photo-editor/`.

## Shape

- **Native only.** The editor draws with Skia, which the app ships for native only. On web `photoEditorAvailable` is false and a tap opens the lightbox, as before.
- **Only `native-file` photos open the editor.** `openImage` in `packages/app/src/composer/index.tsx` sends every other storage type to the lightbox.
- **Marks live in shown pixels.** Every point, box and note is stored in the photo's rotated ("shown") pixel space, so a 90° turn rotates the view, not the marks. `paintPhoto` in `paint.native.ts` draws both the screen and the saved file, so they cannot drift apart.
- **The saved file is upright.** The editor reads EXIF orientation once and bakes it in; Skia writes no EXIF, so the new file needs none.
- **Size cap.** The output keeps the photo's own pixel size, up to 8192 px a side and 40 MP. PNG stays PNG; everything else becomes JPEG at quality 92.
- **The edit is a plain image.** The send-time downscale and the "Send original size" switch apply to it like any other picture. The original file is deleted after the swap.

## Check route

Needs an Android emulator with a debug build (`docs/android.md`) and a test daemon.

1. Attach a photo from the composer's attach menu, tap its thumbnail. The editor opens with "Photo 1" in the top bar.
2. Draw with Pen, Arrow and Box, add a note with Text, turn it 90° in Crop and drag a corner. Done. The thumbnail changes in place and keeps its `#1` label.
3. Edit again, draw, Cancel. "Throw away your edits on this photo?" appears; Throw away keeps the original.
4. With "Send original size" on, send it to a `mock` provider agent. The file in `$PASEO_HOME/uploads/<date>/` keeps the edited photo's full pixel size; with the switch off it is downscaled.

`adb shell input` has no multitouch, so pinch on a note needs raw events. Run `adb root`, then write two-slot `ABS_MT_*` events to `/dev/input/event2` with `sendevent`, setting `ABS_MT_PRESSURE` and `ABS_MT_TOUCH_MAJOR` on each slot or the touch is ignored. `adb root` drops `adb reverse`; add the ports again after it.
