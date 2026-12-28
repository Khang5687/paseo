# Ready at a push

Android: when a notification says that a chat needs you, the app gets that chat ready before you tap.

- **Paseo is closed:** it builds the chat's screen without a window. The tap then only puts the finished screen into one.
- **Paseo is open in the background:** it loads the chat's news. Its links are closed by then, so without this the tap waits for the link, the sign-in and the answer of the host.

Code: `packages/app/modules/paseo-ready-at-push/` (Android), `packages/app/src/ready-at-push/` (JavaScript), `packages/server/src/server/ready-at-push/` (the log). The switch is Settings > Notifications > "Get the chat ready when a notification comes", on by default. iPhone and iPad do not have it: iOS does not start an app for a push like this one.

## When it works

All of these, checked in `ReadyAtPush.heard`:

- The push is a question, a permission or a failure: `reason` is `permission` or `error`, or `question` is set. A chat that is done starts nothing.
- You do not have the app in front (`ReadyRules.work`). A process that never had a window and runs something else, such as photos being sent, is left alone too.
- The last work of either kind began ten minutes ago or more.
- The battery saver is off, and so is the data saver on mobile data. They take the network from an app without a window.
- The switch is on.

An app he stopped by hand (Force stop) gets no push from Google at all, so no notification either. That is Android's rule and is the same without this.

## The notification comes first

The daemon sends a notification with title and text. Firebase shows it by itself, before any of our code runs, and Expo's own background task does not run for such a push. So the module has its own receiver for the broadcast of Google Play services (`com.google.android.c2dm.intent.RECEIVE`), at a lower priority than Firebase's. Nothing in it can stop or delay the notification: errors are caught, and the work runs in a job after it.

## Paseo is closed: the screen is built

1. `PushReceiver` checks the rules above and asks Android for a job at once (an expedited job from Android 12 on). Android keeps the phone awake for the job and gives it the network. The job waits until the notification is there.
2. `ReadyJob` builds the app's screen without a window (`ReadyReactHost.build`). A headless task keeps JavaScript's timers on.
3. JavaScript sees `readyAtPush.chat()`. The start page goes to that chat instead of the last one, the hosts are called, and the chat asks for its news.
4. The news are there (`announcedNews.onceTaken`): the links are closed, the job ends. After 14 s it ends without them. Android's own end is at 20 s.
5. He opens the app: `ReadyReactHost.createSurface` hands the finished screen to the window. What he opened it with is known at the first resume, not before: a closed app is often still in the list of apps, and then Android makes the activity again with its old intent and brings the tap as a new one.
6. He does not: ten minutes later a second job lets the screen go, and its memory with it. It has no deadline, so Android does not wake the phone for it, and while he uses the phone it looks again ten minutes later. Ten minutes is also the pause between two pieces of work, and a new one lets go of the old screen first, so there is never more than one.

The end of the engine takes several steps on two threads. A window that opens meanwhile is forgotten by React Native in one of them, and the app would stand still. So `ReadyReactHost` tells it again (`resumeAgain`). A tap in that moment goes to the JavaScript that is ending, and is brought once more too (`lostTap`).

Android can end the app before that when it needs the memory. The tap is then a normal start. The second job then starts the empty process once, finds nothing and ends.

## Paseo is open in the background: the news are loaded

The same receiver, the same job. It starts the headless task in the engine that is there, with the chat in the task's data, and `newsWhileAlive.load` (`alive.ts`) does the rest:

1. `openWhileHidden` (`host-runtime.ts`) opens the link to the host that sent the push, and to the host in between when it is reached through another one.
2. A chat that is not on the screen you left takes its news through `readAhead`, as the chats read ahead do: into memory when it is loaded there, else into the saved copy. The answer also brings the chat's own row, which holds the question card. The chat you left the app on takes them as if you looked (`isCatchingUp`).
3. The saved copy is written, the link is closed, the job ends. The limits are those of the closed app: 14 s here, 20 s for Android.

Nothing is opened, no page changes and no chat is marked read: that all needs a visible app.

What to know before you change it:

- **The first line opens the link.** JavaScript's timers stand still in the background and go on when the task starts. The timer that closes the links 10 s after you left may still wait there. It leaves them alone once somebody holds them.
- **A link that should be closed by now is not trusted.** Android cuts the links of an app at rest without a word, and the client needs 10 s to notice. So `openWhileHidden` closes what is past its time and opens a new one. Links held for photos stay, and while a file uploads the app does not even ask such a link for a sign of life: the question waits behind the file, and the client would take the silence for a dead link and lose the upload. The news then wait behind the file too, and the work can end without them.
- **No host may hear of you.** On a new link the app tells its host when you last touched it. For three minutes after a touch the host shows alerts in the app instead of sending a push, and a hidden app shows none: the next chat that asks would stay silent. `isUnattended` keeps that message back, in both kinds of work, until you open the app.
- **You tap while the answer is on its way:** the opening chat asks the same question, and `fetchAgentTimelineOnce` lets it join the first one.

## Nobody has seen it yet

A chat built without a window is no visit. What a visit changes goes through `readyAtPush.whenSeen`: the last chat, the visit history, the page to reopen. It runs when he taps the notification of that chat. It is dropped when he opens something else. The recorder of taps stays off until there is a window. Read marks and "he is looking at this chat" need a visible app anyway.

The launch surface covers the built chat until the right page is under it (`endOpeningHold` in `native-splash`):

| He opens                     | He sees                                                |
| ---------------------------- | ------------------------------------------------------ |
| the notification of the chat | the chat at once                                       |
| another notification         | the launch surface until that page is drawn            |
| the icon                     | the launch surface, then the page a start always opens |

One trace stays after the icon: the chat is a tab in its workspace, as after a tap.

Without a window there are no safe area insets. `last-window.tsx` saves the last ones, so that the first layout is already right.

## The log for the battery watch

The app writes down each piece of work and sends it to the host whose push it was, five seconds after the app is in front. The host adds it to `$PASEO_HOME/ready-at-push.jsonl`, one entry a line. An entry can come twice, once more after he opened the app: the last one with an `id` counts. There is no text of a chat in it.

| Field                           |                                                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `at`, `workedMs`, `cpuMs`       | when it began, how long it took, how much processor time                                                                                                                              |
| `outcome`                       | `ready`, `too long`, `opened` (he was faster), `failed`, `stopped by Android`, `cut off` (Android ended the app)                                                                      |
| `batteryBefore`, `batteryAfter` | percent                                                                                                                                                                               |
| `chargeBefore`, `chargeAfter`   | what is left in the battery, in millionths of an ampere hour. A piece of work is far below one percent, so this is the number to read. All of the phone's use is in it, not only ours |
| `charging`                      | on a charger at the end of the work; leave these out                                                                                                                                  |
| `opened`, `openedAfterMs`       | `same` (a tap for this chat), `other`, `icon`, and how long after the push. Missing: not opened within a day, or before the app was in front again                                    |
| `used`                          | the window got the built screen. Missing for an app that was open: it kept its own                                                                                                    |
| `alive`                         | the app was open in the background and loaded the news. Missing: it was closed                                                                                                        |

Read it on the host:

```bash
jq -s 'group_by(.id) | map(last) | group_by((.at / 86400000 | floor), .alive // false) | map({
  day: (.[0].at / 1000 | todate[0:10]),
  app: (if .[0].alive then "open" else "closed" end),
  works: length,
  seconds: (map(.workedMs // 0) | add / 1000 | round),
  cpuSeconds: (map(.cpuMs // 0) | add / 1000 | round),
  mAh: (map(select(.charging | not) | (.chargeBefore // 0) - (.chargeAfter // 0)) | add / 1000 | round),
  tapped: (map(select(.opened == "same")) | length),
  used: (map(select(.used)) | length)
})' ~/.paseo/ready-at-push.jsonl
```

`works` high and `tapped` low means that the work is done for nothing. A host older than the app drops `alive`, and every piece of work then counts as closed.

## Check it again

The lab is the branch `speed-app/lab` of the fork: `phonefarbootpushready1` builds the app twice, sends real pushes through Expo and Google to an emulator, and taps. `lab/native/control.mjs`, `readySession`, has every case above. The label `pushalive` runs those of an app in the background.

On a phone: a chat asks something while Paseo is swiped away, or a minute after you left it. Wait half a minute, tap the notification. The chat is there at once, with the question. Then read the log.

`npm run test:android --workspace=@getpaseo/app` runs `ReadyRulesTest`.
