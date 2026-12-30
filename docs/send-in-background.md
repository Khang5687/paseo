# Send in background

Every message to a chat is saved on the device first and goes out by itself, through a lost connection, a host that is away, and the app leaving the screen. The user never presses Send twice.

Code: `packages/app/src/composer/outbox/` and the native module `packages/app/modules/paseo-send-keep-alive/`. Settings > Chat & panes > Sending > "Keep sending in the background" rules only the last part: with it off, a send pauses while the app is away and goes on when it is back.

## What the user sees

- **Host is there**: as with any send. Photos count up above the composer ("Sending 2 of 4 photos…").
- **No answer for 3 s**: the line under the message says "Sending…" until the host has it. A link can die without a word, and the regular sign of life takes up to 45 s to notice. So the app also asks for one right then (`awaitAnswer` in `outbox/index.ts`), and about 10 s later the message says when it goes out. While a file uploads to that host it does not ask: the question waits behind the file, and a slow file would end the connection.
- **Host is away**: the message is in the chat at once, the composer is free, and the line under the message says "Goes out when omen is back." with Cancel (`outbox/message-wait.tsx`). It waits as long as it takes. Cancel puts the words and photos back in the composer.
- **It left once and the answer got lost**: the same line without Cancel, because the host may have it.
- **Another message right after it**: the composer is free as soon as the message is on the list, so the next one shows in the chat at once.
- **Real failure** (the host refuses it, a file is over the upload limit): the composer gets the message back with the host's reason and Retry, on one line above the box. When the provider refused it, the chat already gives the reason under the message (`chatShowsRefusal`), so there is no line and no Retry: Send is the way to send it again. The messages he sent after it come back with it, each below the one before and above what he is typing, so nothing reaches the agent ahead of what he wrote first. A command such as `/compact` only works as a message of its own: it stays on the list, with a line that says so, and comes into the composer once that is empty.

Answers sent from the question cards, Needs you, the board and the markup pad are messages, so they follow the same rule. While they wait, their cards are away (`questions/on-the-way.ts`); Cancel brings the cards back with the answers in them. A host that is away still counts such a chat as waiting for the user, so the sidebar dot stays amber until the host has the answer.

With the app closed or asleep nothing goes out. The message goes when the app is open again.

## Why it was needed

Two things closed the connection under an upload once the app left the screen:

- The app itself closes host sockets 10 s after it leaves the screen on phones (`NATIVE_BACKGROUND_POLICY` in `packages/app/src/runtime/host-runtime.ts`), to save battery.
- On Android, Home pauses the React Native host, and React Native stops JS timers. The connection's 10 s ping stops, and the daemon closes the socket when its 45 s lease runs out.

The upload in flight died with "Client suspended", "Transport closed" or "Connection aborted", and the composer handed the message back with that error.

While the to-send list has work, it holds the sockets open (`holdSocketsOpen`); the 10 s suspend starts from when it is done.

## The to-send list

`composer/outbox/store.ts` holds the list and `composer/outbox/saved-list.ts` saves it on the device (AsyncStorage). One entry per message, written at Send, before the first upload, and after each photo:

- `id` is the message id on the wire, the same on every try. The optimistic timeline row uses it too.
- `text` may miss the last letter for a moment. On a phone the tap on Send can overtake the keyboard, so the message is saved with the words he saw and leaves with the keyboard's last word (`components/ui/text-input/last-words.ts`).
- `uploads` holds the photos already on the host, in order. A retry starts at the next photo. The daemon never prunes uploads (`packages/server/src/server/upload-location.ts`), so saved upload ids stay valid after hours.
- `sendStarted` is set before `sendAgentMessage`. Once set, a retry first asks the host whether it took the message (`findMessageDelivery`: the agent's queue, then its history after `since`). Hosts from v0.8.0 (`agentRequestReceipts`) also run a message id only once; an older host would run a direct send twice without that question.

- `questionIds` names the ❓ questions the message answers.

A send with a staged provider switch, a voice upload override or a workspace attachment (a browser element, a review) cannot be stored and keeps the old path below. So do photos for a host without `uploadedImageAttachments`.

## Several windows

On web and desktop all windows and tabs share the saved list. Each entry belongs to one window, the one that holds its Web Lock, and only that window shows it, sends it and takes it back. Without that, a message cancelled in one window went out from the other. The browser frees the locks of a window that closes or reloads, and an open window then takes over what it left. A page over plain http has no Web Locks: there, a tab opened while a message waits sends it too.

## Order

The messages of a chat arrive in the order they were sent (`outbox/order.ts`). Messages from the composer go one after the other, each after the host's answer to the one before: a refused one goes back, and must find the ones behind it still on the device. So do messages that waited, because the host works on several at once, and one with photos takes longer than the words behind it. Answers from the cards follow as soon as the one before is on the socket, and go on when a message before them is refused. An interrupting send behind a waiting message becomes a steer, so it does not cut off the turn that message started.

## When it tries again

The client's own backoff grows to 30 s. `reconnectNow` (`packages/app/src/runtime/host-runtime.ts`) skips it: on Send with the host away and on a tap on the Reconnecting pill. A device that joins a network or changes to another one (`bindHostRuntimeNetwork`) also drops the tries on their way (`networkChanged`), because the new network carries nothing of them. A Send or a tap leaves a try on its way alone: on a slow link a sign-in takes seconds, and one started over with each message never ends. Neither does anything for sockets the app itself closed in the background.

## Sends that cannot be stored

`sendAndConfirm` (`composer/submission/send-and-confirm.ts`) carries them. The composer stays busy until they end, and they wait for the messages before them; the app's own commands that end or copy the chat (`/clear`, `/exit`, `/fork`) wait too. With the host away they fail at once and the composer keeps the words. When the answer is lost it asks the host whether it took the message once the connection is back. A host that does not show the message may still be working on it: starting an agent process takes up to 20 seconds, and nothing is in the history before that. So the app repeats the send with the same message id. The host makes the repeat wait for the first try and answers with its real outcome. Hosts without `agentRequestReceipts` get no repeat.

The first message of a new chat has no agent to go to, so it is not on the list either. The box empties at Send, but the saved draft keeps the words and photos until the host has made the chat (`keepDraftOnDevice` in `stores/draft-store`). An app closed before that opens with them in the box. Sending the same words again makes no second chat, because the creation key is the same (`composer/draft/creation-key.ts`); photos get new upload ids, so with them it does.

"Connection lost. Reconnect to check if your message was sent." is left for a host that stays away for 5 minutes or cannot account for the message itself. Retry then uses a new message id, so the app first asks the host about the earlier one.

A steer the agent process took counts as sent even when the turn ended while it answered. A steer it did not take starts its own turn when the chat is idle by then.

## Answers to a permission, a plan or a question box

The to-send list does not carry these. `answerPermission` (`agent-stream/permission-answers.ts`) keeps the answer in memory, outside the card, so it goes out after the user left the chat, and every card of that request (chat, board, Needs you) shows the same line and what the user picked. It waits as long as the app is open, with Cancel until it left the device once. It is not saved: an OK that goes out days later, after a restart of the app, is worse than being asked again.

After a wait `deliverPermissionAnswer` asks the host first whether the request is still open. When it ended in the meantime (another device answered, the daemon restarted), nothing is sent and a toast says so, since the card is gone by then. A refusal gets the same look, because another device can answer in between. When the answer left once and its reply got lost, the app cannot tell whose answer ended the request, so the toast says the answer may not have arrived.

## Retries and restarts

`deliverOutboxEntry` (`composer/outbox/deliver.ts`) retries a transient error: a `DaemonConnectionError` or a transport/socket/connection message. It waits for the host with no limit; only Cancel ends the wait. A message that stands behind earlier ones when the host goes away waits for its host again, with its own line and Cancel.

A message cut off by the app being killed resumes at the next launch (`startSendOutbox` in `packages/app/index.ts`). A row lives in memory only, so the chat shows its waiting messages again once it is loaded (`showLeftMessages`). If a message from the composer fails for real, the entry keeps its `failure`, and the ones behind it get an empty one; that chat's composer, once idle, puts the text and photos back above what the box holds, with the error and Retry when the chat does not give the reason (`outbox/hand-back.ts` says which of them). After a restart it does the same. "Try again" on a failed turn is such a message too: refused again, it goes into the box. Its photos stay out of attachment GC while the entry exists (`readOutboxAttachmentIds`).

## Keeping the process alive

- **Android**: `PaseoSendService`, a foreground service of type `shortService`, runs while photos upload, a message waits for its host (at most 5 minutes), or the app leaves the screen with a message still on its way. It shows "Sending 4 photos to <chat>" or, for words, "Sending a message to <chat>", and runs the headless JS task `PaseoSendInBackground`, which resolves when the list is empty. The headless task is what keeps JS timers running: `JavaTimerManager` pauses timers on host pause unless a headless task is active. `shortService` needs no extra permission and no Play Console declaration; Android allows about 3 minutes, then the service stops and an unfinished send resumes when the app is back. Android 12+ delays a foreground notice by about 10 s, so a short send shows nothing. The service starts at Send while the app is on screen; Android refuses to start one from the background, but gives an app that leaves the screen a few seconds. So words with no answer yet start it at that moment: their link may be dead without a word, and by the time that shows it is too late.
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
7. Settings > Chat & panes > Sending, turn off "Keep sending in the background", repeat steps 3 to 5: nothing uploads while away, and the send goes on when the app is back.
8. Turn flight mode on, send a message and press Home at once; wait 30 s, turn flight mode off: the host gets the message with the app still away.
9. Turn flight mode on, send three messages, cancel the second, turn flight mode off: the other two arrive in order within a few seconds.

A sent message whose local copy meets the host's row the wrong way logs a `[send-copy]` warning (ids, seqs, epoch and load path, no text): on the phone read it with `adb logcat | grep send-copy`, on web in the browser console. `live_row_unmatched` means the live row for the send matched no local copy, `host_row_missed_live` that a history page settled a copy whose row the cursor had already passed, `dropped_without_host_row` that a page dropped the copy because the host's row lies outside it (`packages/app/src/timeline/send-copy-diagnostics.ts`).

Tests: `packages/app/src/composer/outbox/outbox.test.ts` (random sends, drops and cancels: each message arrives once and in order, or came back to him; a message with no answer for 3 s says so; a refused one comes back with those behind it), `packages/app/src/composer/quick-second-send.browser.test.tsx` (the same in the real message box), `deliver.test.ts` beside it (resume after a drop, no double send, real failures), the to-send list cases in `packages/app/src/composer/actions.test.ts`, the socket hold and `reconnectNow` in `packages/app/src/runtime/host-runtime.test.ts`, and `packages/app/e2e/browser/messages-offline.spec.ts` (order, Cancel, app closed, question answers).
