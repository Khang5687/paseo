# Send in background

A message with photos survives a lost connection and the app leaving the screen. The send is saved on the device before the first upload, retried by itself, and kept running after Home. The user never presses Send twice.

Code: `packages/app/src/composer/outbox/` and the native module `packages/app/modules/paseo-send-keep-alive/`. Settings > Chat & panes > Sending > "Keep sending photos in the background" turns all of it off; off means one inline try, as before.

## Why it was needed

Two things closed the connection under an upload once the app left the screen:

- The app itself closes host sockets 10 s after it leaves the screen on phones (`NATIVE_BACKGROUND_POLICY` in `packages/app/src/runtime/host-runtime.ts`), to save battery.
- On Android, Home pauses the React Native host, and React Native stops JS timers. The connection's 10 s ping stops, and the daemon closes the socket when its 45 s lease runs out.

The upload in flight died with "Client suspended", "Transport closed" or "Connection aborted", and the composer handed the message back with that error.

While the to-send list has work, it holds the sockets open (`holdSocketsOpen`); the 10 s suspend starts from when it is done.

## The to-send list

`composer/outbox/store.ts` is a persisted zustand store (AsyncStorage). One entry per message, written before the first upload and after each photo:

- `id` is the message id on the wire, the same on every try. The optimistic timeline row uses it too.
- `uploads` holds the photos already on the host, in order. A retry starts at the next photo. The daemon never prunes uploads (`packages/server/src/server/upload-location.ts`), so saved upload ids stay valid after hours.
- `sendStarted` is set before `sendAgentMessage`. Once set, a retry first asks the host whether it took the message (`findMessageDelivery`: the agent's queue, then its history after `since`). Hosts from v0.8.0 (`agentRequestReceipts`) also run a message id only once; an older host would run a direct send twice without that question.

Only sends with at least one photo, to a host with `uploadedImageAttachments`, without a staged provider switch or a voice upload override, use the list. Workspace attachments (browser elements, reviews) cannot be stored and keep the old path.

## Sends without photos

`sendAndConfirm` (`composer/submission/send-and-confirm.ts`) carries every send that does not use the list. When the answer is lost it asks the host the same question once the connection is back. A host that does not show the message may still be working on it: starting an agent process takes up to 20 seconds, and nothing is in the history before that. So the app repeats the send with the same message id. The host makes the repeat wait for the first try and answers with its real outcome, and the composer shows that: the message is in the chat, or the text is back in the box with the host's own reason. Hosts without `agentRequestReceipts` get no repeat.

"Paseo could not confirm that your message was sent" is left for a host that stays away for 5 minutes or cannot account for the message itself. Retry then uses a new message id, so the app first asks the host about the earlier one.

A steer the agent process took counts as sent even when the turn ended while it answered. A steer it did not take starts its own turn when the chat is idle by then.

## Answers to a permission, a plan or a question box

The to-send list does not carry these. `answerPermission` (`agent-stream/permission-answers.ts`) keeps the answer in memory, outside the card, so it goes out after the user left the chat, and every card of that request (chat, board, Needs you) shows the same line and what the user picked. It waits as long as the app is open, with Cancel until it left the device once. It is not saved: an OK that goes out days later, after a restart of the app, is worse than being asked again.

After a wait `deliverPermissionAnswer` asks the host first whether the request is still open. When it ended in the meantime (another device answered, the daemon restarted), nothing is sent and a toast says so, since the card is gone by then. A refusal gets the same look, because another device can answer in between. When the answer left once and its reply got lost, the app cannot tell whose answer ended the request, so the toast says the answer may not have arrived.

## Retries and real failures

`deliverOutboxEntry` (`composer/outbox/deliver.ts`) retries a transient error: a `DaemonConnectionError` or a transport/socket/connection message. It waits for the host to come back for up to 5 minutes with the app on screen; background time does not count (`waitForConnectedClient` in `composer/submission/host-delivery-check.ts`). A host refusing an upload, a file over the upload limit, or 5 minutes offline is a real failure: the composer gets its message back with one Retry.

While the list sends, the composer shows "Sending 2 of 4 photos…" (`composer-send-progress`) instead of an error.

A send cut off by the app being killed resumes at the next launch (`startSendOutbox` in `packages/app/index.ts`). It does not re-add the optimistic row; the progress line and the host's echo show it. If it then fails for real, the entry keeps its `failure`; that chat's composer, once idle, puts the text and photos back above what the box holds, with the error and Retry. Its photos stay out of attachment GC while the entry exists (`collectOutboxAttachmentIds`).

## Keeping the process alive

- **Android**: `PaseoSendService`, a foreground service of type `shortService`, runs while the list sends. It shows "Sending 4 photos to <chat>" and runs the headless JS task `PaseoSendInBackground`, which resolves when the list is empty. The headless task is what keeps JS timers running: `JavaTimerManager` pauses timers on host pause unless a headless task is active. `shortService` needs no extra permission and no Play Console declaration; Android allows about 3 minutes, then the service stops and an unfinished send resumes when the app is back. Android 12+ delays a foreground notice by about 10 s, so a short send shows nothing. The service starts at Send while the app is on screen; Android refuses to start one from the background, which is fine.
- **iOS**: `beginBackgroundTask`, about 30 s of grace. A longer send resumes when the app is back.
- **Web and desktop**: nothing; a hidden window keeps running.

## Check route

Android emulator or phone, fork APK, paired with a dev daemon (`PASEO_NODE_ENV=development` gives the `mock` provider, so no model is called):

1. Slow the link so a send takes about a minute: put a rate-limited TCP proxy (about 300 KB/s each way) in front of the daemon, `adb -s emulator-5554 reverse tcp:<proxy port> tcp:<proxy port>`, and connect the app to `localhost:<proxy port>`.
2. Open a chat, attach 4 photos of about 4 MB each. Wait about 30 s: the draft sync uploads its own copy of the photos, and starting earlier halves the send's speed.
3. Press Send. The composer shows "Sending 1 of 4 photos…", counting up.
4. Within a second press Home. About 10 s later the notice "Sending 4 photos to <chat>" appears in the shade.
5. Stay away 100 s; the host gets the message while the app is in the background (`timeline_rows` in the dev home's `paseo.db`). Open the app: the message is in the chat once, with 4 photos, no error, and the notice is gone.
6. Drop the proxy's sockets mid-send, or `am force-stop` the app mid-send and open it again: the send goes on, each photo is stored once on the host, the message arrives once.
7. Settings > Chat & panes > Sending, turn off "Keep sending photos in the background", repeat steps 3 to 5: nothing uploads while away, and the app comes back with "Transport closed (code 1006)". Away only 30 s, the old path finished late without an error in our run, so stay away long enough.

The 5-minute offline limit is covered by the unit tests, not by this route.

A sent message whose local copy meets the host's row the wrong way logs a `[send-copy]` warning (ids, seqs, epoch and load path, no text): on the phone read it with `adb logcat | grep send-copy`, on web in the browser console. `live_row_unmatched` means the live row for the send matched no local copy, `host_row_missed_live` that a history page settled a copy whose row the cursor had already passed, `dropped_without_host_row` that a page dropped the copy because the host's row lies outside it (`packages/app/src/timeline/send-copy-diagnostics.ts`).

Unit tests: `packages/app/src/composer/outbox/deliver.test.ts` (resume after a drop, no double send, offline limit, real failures), the to-send list cases in `packages/app/src/composer/actions.test.ts`, and the socket hold in `packages/app/src/runtime/host-runtime.test.ts`.
