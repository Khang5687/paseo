# Downloads

Where the Download button puts a file, and who decides. Every Download goes through `useFileDownload` → `download-store.ts` → `downloads/save-file` (`.web.ts` for browser and Electron, the base file for iOS and Android). It also keeps a pinned copy in Saved on this device ([offline-files.md](offline-files.md)); that copy never asks and never moves.

Over a relay or SSH session the download streams once into that pinned copy (`addSavedFile`, up to 500 MB, with progress in the download bar), then delivers from it: a copy in the cache folder on phones, a Blob in the browser, the managed file path on Electron. Direct connections still fetch over HTTP and save the pinned copy in the background.

## The setting

Settings → Files → "Ask where to save" (`downloadAskWhere`) is on by default, except on Android, where it is off. The `android-system-downloads` entry in `hooks/use-settings/migrations.ts` moves a phone that stored the old default over once; a phone with a picked folder keeps its answers.

| Platform         | On (ask)                                                | Off                                                                                           |
| ---------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Electron desktop | Native Save dialog, starting in Downloads               | Writes `Downloads/Paseo/<name>`, adds ` (1)` instead of overwriting, note with Show in folder |
| Browser          | The browser decides; the switch is disabled with a note | Same                                                                                          |
| iOS              | Share sheet (it has Save to Files and Save Video)       | `Documents/Downloads`, which Files shows as On My iPhone › Paseo                              |
| Android          | System folder picker every time                         | Straight to Downloads/Paseo, or to the folder picked in Settings (`downloadFolderUri`)        |

Share is a separate action. It always opens the share sheet on phones and the browser download on web, whatever this setting says. Nothing else on Android opens the share sheet.

## The download bar

`components/download-bar.tsx` shows the newest entry in `download-store.ts`, app-wide, right under the screen header. It holds the file name and percent while the download runs, then a one-line note. It never covers the composer. A copy under 5 MB gets no bar (`withTransferProgress`), only the note. Fork app updates never use it; their progress is on the Update card ([fork updates](fork-updates.md#phone)).

- **Phone:** a full-width strip in its own row under the header (`DownloadStrip`, rendered by `CompactHeader`), so it pushes the screen down. Over the content it covered the chat's newest lines. While it shows, the chat's floating header stops floating (`FloatingHeaderLayout`). Every phone header can hold the strip, and so can a sheet that covers one (`SheetPane`), so it stays in view when the owner leaves the chat that started it; only one in an active panel draws it, a sheet before a header and then the newest mounted, so a screen under a pushed one or a kept workspace never shows a second copy.
- **Wide window:** a centered box over the content, mounted once at the root, so it leaves the sidebar alone.

The note says where the file went and what it can do next: Show in folder on desktop, and, for a file another device sent ([notifications.md](notifications.md)), Open, which goes to the Saved copy. An APK there also gets Install on Android. A file Paseo has no panel for gets Open with instead of Open, and so does a file that went to a folder.

## Downloads/Paseo on Android

`paseoFiles.saveToDownloads` (`packages/app/modules/paseo-files`) copies the file into the phone's own Downloads folder through MediaStore. That needs no permission and no picker from Android 10, the oldest version the app runs on. The file stays hidden from other apps until all its bytes are counted. Android can still list a file that was deleted from the folder and then refuses a new one of that name, so the module has the folder scanned first. An Android binary without the module picks a folder once instead.

## Open with

A file Paseo cannot show has one page, `FileCard` (`file-pane/file-card.tsx`), in a workspace tab and on the Saved screen: icon, name, size, then the actions. On Android the first is Open with (Install for an APK where the build may install packages), then Download, with Share and Send to small under them. Elsewhere it is Download and Send to. Download on a Saved copy (`deliverSaved` in `download-store.ts`) works with every host asleep.

A file Paseo does show has Open with in its file menu, next to Download (`workspace/file-actions`), and on the bar over an offline copy.

`downloads/open-with.android.ts` calls `paseoFiles.chooseApp`, which starts Android's chooser with read access to one file. The chooser always lists the apps, where a plain `ACTION_VIEW` goes straight to the one the owner once answered "Always" for. The type comes from `openWithType`: hosts report `application/octet-stream` for most binaries, and few apps claim that, so the type Android knows for the file's extension stands in. When no app claims the type, the same file goes out once more as `*/*`, which lists every app that opens anything.

The app gets a copy in the cache folder with the file's own name (`copySavedFile`), because a Saved copy is named after an internal id. A file that is only on the host is saved here first, without a pin, so it ages out of Saved.

## PDFs on Android

Browsers, Electron and iOS show a PDF with their own viewer. Android's WebView has none, so the app draws the pages itself: `PdfView` in `packages/app/modules/paseo-files`, on Android's `PdfRenderer`. That adds no library and no size to the app. `file-panels/pdf/support.android.ts` tells the panel resolver whether the binary has the view; without it a PDF opens like any file Paseo cannot show.

- The engine allows one open page at a time and is not thread safe. `PdfDocument` owns it on one thread; the view never touches it.
- A page is drawn once at the width of the view, or smaller when its picture would pass 16 MB (a phone on its side, a tablet). Where that is too coarse, zoomed or not, the part on screen is drawn again sharp 120 ms after the fingers rest, so memory does not grow with the zoom.
- The pictures share 64 MB, but the pages on screen and the next one are never dropped for it. A cache that drops them is asked for them again at once, and the page redraws without end.
- A hidden tab, or the app in the background, holds no pictures.
- At zoom 1 a sideways drag belongs to the app's side panels. A vertical drag, two fingers, or any drag while zoomed calls `requestDisallowInterceptTouchEvent`.
- A PDF with a password, or a broken one, says so and points to another app. There is no text selection, search or links.

Compared and not used: `react-native-pdf` ships its own PDFium per processor and had crashes on phones with 16 KB memory pages; `androidx.pdf` is a beta that needs a Fragment and Android 12 with a Play update.

## Installing an APK

Install hands the Saved copy to Android's package installer: `ACTION_VIEW` with type `application/vnd.android.package-archive` and `FLAG_GRANT_READ_URI_PERMISSION`, through `expo-intent-launcher` (`downloads/install-package.android.ts`). The URI is the copy's `contentUri` from `expo-file-system`'s FileProvider, which shares the cache folder Saved files live in, so nothing is copied first. The first time, Android asks to allow installs from Paseo and sends the user to Settings; that install request is dropped, so after allowing it the user taps Install again and gets Android's own update screen. The same button is on the offline copy bar of an APK in Saved, which is where that second tap usually happens once the note has closed. A chat link to an APK this device saved after the message opens that Saved copy, so a second tap on the link reaches Install without downloading again; a copy with the same name saved before the message is an older build and does not count ([offline-files.md](offline-files.md#chat-links-open-the-saved-copy)).

The installer refuses apps that do not declare `REQUEST_INSTALL_PACKAGES`, and Google Play restricts that permission. `app.config.js` declares it only for the debug variant (`APP_VARIANT=development`, not F-Droid), and passes `extra.installPackages` so the app hides Install everywhere else (`canInstallPackages` in `constants/build-profile.ts`). The permission and the new module are native: they need a new Android build.

## Gotchas

- **A file written to a picked folder is checked before the app says "saved".** The folder belongs to another app's document provider. `paseoFiles.saveToFolder` writes `<name>.part`, compares the size, and only then renames it, so an app that Android kills halfway leaves no cut file under the real name. Saves into one folder wait for each other, because Android may give two new files of one name the same free name, and one would replace the other. Saves into different folders do not wait, so a folder that hangs holds up only itself. A binary without the module uses `writeWhole` (`downloads/write-whole.ts`), which cannot rename. Do not use `file.copy(target, { overwrite: true })` of `expo-file-system` for a `content://` target: it deletes the document, then writes to its old address.

- **iOS shows all of Documents.** `UIFileSharingEnabled` and `LSSupportsOpeningDocumentsInPlace` (in `app.config.js`) expose the whole app Documents folder, including `SQLite/` and the skins cache. Downloads go in a `Downloads` subfolder so they stay apart from those. The keys are native config: they need a new iOS build.
- **Android has no "save as" picker.** `expo-file-system` offers a folder picker (`Directory.pickDirectoryAsync`), not `ACTION_CREATE_DOCUMENT`, so "ask" picks a folder each time and keeps the file's own name. A real save-as dialog needs a small native module. The library persists the picked folder's permission.
- **A picked folder that cannot be had** sends the file to Downloads/Paseo, and the note says why (`downloads/chosen-folder.ts`). `paseoFiles.findFolder` tells two cases apart. "Gone": the permission was revoked, the app behind the folder was removed, or the folder was deleted from the phone's own storage. Then the setting returns to the default. "Silent": no answer in ten seconds, a folder that takes no new file, or a "not found" from a place that is not on the phone (a cloud app, an SD card), because Android gives that same answer while the place is offline. Then the folder stays picked. Do not use `directory.exists` for this: it blocks the JavaScript thread until the other app answers, and says "no" to every problem. A write that breaks off after the first byte is still an error.
- **The Electron main process copies the file.** A streamed Download sends `sourcePath`, a file in managed storage, over IPC (`paseo:files:save`); main copies it with `COPYFILE_EXCL`, so no bytes cross IPC. The older `bytes` input stays for the HTTP path. Main strips any directory part from the name, refuses a `sourcePath` outside managed storage, and "show in folder" only opens paths main wrote itself.
- **A desktop shell older than this feature** has no `files` bridge; the app falls back to the browser download there (`COMPAT(desktopFileSave)`).

## Checking it again

- Unit: `npx vitest run src/stores/download-store.test.ts src/downloads src/send-to` in `packages/app`; `npx vitest run src/features/file-save.test.ts` in `packages/desktop`.
- Browser: `npx playwright test e2e/browser/save-location.spec.ts` shows the switch at 390×844 and the Show in folder note; `e2e/browser/download-bar.spec.ts` plays a file sent to the phone at 390×844: the bar under the header, the "saved" note, Open.
- Install: a debug Android build on an emulator, against a dev daemon on another port (`PASEO_LISTEN=127.0.0.1:<port>`, `adb reverse` for it and Metro; check `adb reverse --list` after an install, the rules were gone after one). Send the APK by calling the dev daemon's agent MCP: `curl -X POST http://127.0.0.1:<port>/mcp/agents -H "content-type: application/json" -H "accept: application/json, text/event-stream"` with a JSON-RPC `tools/call` of `send_file_to_device` and `{"path": "<apk>"}`. The notice closes after 8 seconds, so script the send and the tap together. Expect the bar under the header, then "<file> saved" with Open and Install; Install asks to allow installs from Paseo Debug, then Install on the Saved copy shows "Do you want to update this app?". A production build (`APP_VARIANT` unset) shows no Install button.
- Electron: `PASEO_HOME` set to a scratch dir, run the desktop app, Download a file with the switch on (Save dialog) and off (file in `~/Downloads/Paseo`, note with Show in folder).
- Big file: the "Checking it again" route in [offline-files.md](offline-files.md) covers a 300 MB save with a memory number.
