# Notifications

Use `notification-open` for OS notification taps. It owns delivery, parsing,
process-local deduplication, startup readiness, and native acknowledgement.
Keep agent and workspace navigation in their existing navigation modules.
Import the pure API from `@/notification-open` and the app-shell component from
`@/notification-open/react`; senders must not load the React routing runtime.

Agent payloads name a host and agent. Ignore their workspace hint when opening:
the agent can move after a notification is sent. Use `navigateToAgent`, which
uses the current store record or the agent route to resolve the workspace from
the host. Terminal payloads name their workspace and use `navigateToWorkspace`.
Plugin payloads carry `kind: "plugin"`, `serverId`, `pluginId`, `notificationId`,
and optional `open` and `data`; `openPluginNotification` in
`packages/app/src/plugins/notification-open.ts` waits up to 8 seconds for the
target host's plugin catalog to settle on cold launch, runs registered
`client.onNotificationOpen` handlers with caught error isolation, and falls back
to declarative `open` (`agent`, `workspace`, `screen`) or the host root route.

Note payloads add `noteId` to an agent or terminal payload (built by
`noteNotificationData`). The router resolves the note from the notes store,
else fetches it from its host (`findNote`), and opens it with `openNote`. A
missing note or unreachable host falls back to the agent or terminal fields.
Fired notes reach web and desktop on a separate `notes.fired` event feed,
subscribed only on hosts advertising `features.notes`; older hosts reject the
unknown event name. The daemon marks one recipient with `shouldNotify`.

Files sent from another device ("Send to…", or the `send_file_to_device` agent
tool) add `sentFilePath` to the payload. The tap keeps the file in Saved
through `addSavedFile` (the notification carries a path, never bytes), with
the download bar while it copies, then shows the "<file> saved" note with Open
and, for an APK on Android, Install ([downloads.md](downloads.md#the-download-bar)).
It does not leave the screen the owner is on. A host that is not connected after
10 seconds, or a file over the offline size limit, shows a toast and saves
nothing. `sentFilePath` wins over every other field. The daemon keeps its own device list
(`file-devices.json`, built from `files.devices.register.request`) apart from
the push token store: that store drops a token after 48 hours without
activity, and a file sent to a phone that has not been opened for days must
still arrive. An app registers under its `installId`, the id it keeps in its own
storage, not under the client id of the connection: a connection
[routed through another host](connected-hosts.md#ownership-and-authority) gets a
new client id for every origin session, and each one used to add another "Mac app".
Entries that share a name and kind count as one device when an agent picks by
name: the connected one, else the last seen. Phones get a push; web and desktop apps get a `files.sent` event
on their open connection and raise the OS notification themselves, so they
receive nothing while closed. A phone with its app open also gets `files.sent`
and shows an in-app toast, because a foreground push shows no banner.

See [agent targets and deferred opens](expo-router.md#agent-targets) for route
ownership and workspace recovery. Per-device notification preferences
(`@getpaseo/protocol/notification-preferences`) sync with mobile push tokens via
`register_push_token` (gated on `server_info.features.pushNotificationPreferences`)
so the daemon filters Expo pushes per token, while desktop and web clients filter
in-app OS notifications locally before calling `sendOsNotification`. Notification
generation and presence remain daemon concerns.

`hidePreviews` is one of those preferences. When it is on, the daemon strips
previews and paths from that token's push at `packages/server/src/server/push/`
and keeps only the routing IDs above. Older daemons ignore it, so the app warns
when a connected host lacks `server_info.features.pushNotificationHidePreviews`.

## Question alerts

A finished reply that asks a `❓` question ([questions.md](questions.md#finding-questions)) is
announced as one: "Sidebar chat asks: Strip icons", with the question's text as the body. The
payload carries `question: true`, and the needs-input switch decides whether it alerts, not the
finished switch. Only the reply that ends the turn is read. A question asked earlier in the turn
is on Needs you but does not change the alert.

To check it again: `npx vitest run src/server/websocket-server.notifications.test.ts -t "asks him"`
from `packages/server`.

## Agent error alerts

An error alert names the chat and says why in a few words: "Wenan chat: ChatGPT
usage limit, back at 18:00". The daemon builds it from the chat's title and the
agent's `lastError` (`packages/protocol/src/agent-error-reason.ts`): usage limit
and rate limit with the reset time when the error carries one (daemon-local
clock), balance empty, login expired, no API key, no internet, safety refusal;
anything else is the error's first line, cut short. Add a new kind there, with a
case in its test, when an error keeps showing up as a raw first line.

An error alerts (push and in-app banner) only on a chat the user wrote to in the
last 24 hours (`isQuietAgentError`, `lastUserMessageAt`). Cleanup jobs and other
agents wake old chats, and a spent usage limit there is not the user's problem.
Messages from other agents, schedules and change-request updates are recorded as
tool calls, not user messages, so they never count. A quiet error still raises
attention, so the chat gets its red mark.

To check it again: `npx vitest run src/agent-error-reason.test.ts
src/agent-attention-notification.test.ts` from `packages/protocol`, and
`npx vitest run src/server/websocket-server.notifications.test.ts -t "error
notifications"` from `packages/server`.

## Native delivery

Keep the router instance at module scope. Android's `singleTask` Activity can
finish on Back while its JS context remains alive. A React ref is lost when the
root remounts; process-local handled IDs must survive that remount.

Clear `lastNotificationResponse` after dispatch. Reading a launch response does
not acknowledge it. Without clearing it, a later Activity launch can reopen the
old agent.

With expo-notifications 57, Android also replays its pending response list to
new native listeners. Clearing the last response does not drain that list.
Deduplication covers listener registration within one JS context. A development
JS reload creates another context and can replay a cold-launch response; do not
add persisted handled IDs to compensate. Recheck this limitation when upgrading
expo-notifications.

iOS drains pending responses when its delegate first handles them. Push data
read by Expo arrives under `userInfo.body`; simulator payloads must match:

```json
{
  "aps": { "alert": { "title": "Agent finished", "body": "Open the agent" }, "sound": "default" },
  "body": {
    "serverId": "host",
    "workspaceId": "workspace",
    "agentId": "agent",
    "reason": "finished"
  }
}
```

Android makes an Activity of an app it ended again with the intent that first made it, and
brings a new tap after that as `onNewIntent`. So an old tap can come once more, days later, and
Expo keeps only the first of the two: he taps one chat and gets another. `SeenTaps`
(`modules/paseo-ready-at-push`) keeps the last 20 message ids, and the one that made the Activity for
as long as it lives, and takes an old one out of the intent before Expo reads it.

An Android FCM launch intent needs `google.message_id` and a JSON `body` extra.
An arbitrary Activity launch with data extras does not exercise Expo's FCM path.

Foreground pushes remain in Notification Center without a banner or sound.
This preserves notifications sent with stale presence information.

A phone schedules its own time-note reminder, on the push Android channel and
with the push payload shape, identified by `localReminderId`. Creating the note
records `localReminder: {deviceId, at}`; while that claim matches `wait.at` the
daemon resolves the note without pushing, so the owner gets one alert.
`NoteRemindersHost` reschedules or cancels reminders from note snapshots while
the app is in the foreground; a note missing from an online snapshot is
cancelled. Web has no local reminders.

Native clients have no DOM events, so presence comes from `@/hooks/native-user-activity`: touches on the root `GestureHandlerRootView` and edits in the native `EditingTextInput` refresh `lastActivityAt`. Touches inside a native `Modal` open a separate window and do not reach the root.

The spend warning is the one push with action buttons: Open and Pause it under the `spend_warning`
category, Open and Put on hold under `spend_warning_main`. The router pauses the chat, then opens
it. See [spend.md](spend.md).

## GPUI delivery

The GPUI desktop client has no Electron bridge, DOM, or Expo push. `gpui-notifications`
owns its delivery through `@react-native-gpui/notifications`, and two `.gpui` seams bind it:
`utils/os-notifications.gpui.ts` (send, permission) and `notification-open/source.gpui.ts` (taps).
Tests bind `createGpuiNotifications` to a fake module; only `native.ts` requires the real one.

- Permission is asked on the first send, not at startup: `AppShell` only requests it when
  `getDesktopHost()` exists, which GPUI never has. Linux and Windows report `granted`; a bundled
  macOS app prompts on its first notification.
- The module hands `data` back only while the app that posted the notification is still running,
  and remembers the 128 most recent notifications. The open target is stored in `data`, so a tap
  on a notification from an earlier run, or one older than the 128 most recent, opens nothing. An unbundled macOS debug binary posts through AppleScript and reports no taps.
- Paseo passes no notification id, so every send is its own notification.
- Plugin notifications are not delivered on GPUI: `session-context` subscribes to them only when
  `!isNative`, and GPUI counts as native.

## Startup and verification

Wait for the root navigator, host registry, remembered selection, and startup
redirects before handing off a tap. A compact agent route must demand the host's
directory itself; its sidebar can be closed for the entire cold launch.

Verify warm and cold taps, stale and missing workspace hints, two distinct taps,
and Android Back followed by launcher reopen or a different notification tap. Check the focused tab and every
workspace's saved layout, since a foreign pinned tab survives navigation.
Use the daemon's payload shape on both iOS and Android; a browser event alone
does not test native replay or acknowledgement.

To check "Send to…" without a phone, run a dev daemon in a scratch `PASEO_HOME` and the web app at 390×844. Connect a second client (`DaemonClient`, `registerFileDevice({ name, kind: "desktop" })`, `observeEvents(["files.sent"], { notifications: true })`) as the target. Right-click a file in Files, pick Send to…, pick that device: the app toasts "Sent to …" and the client logs `files.sent`. Dispatch `paseo:web-notification-click` on `window` with `{ serverId, sentFilePath }` as `detail.data` to play the tap: the "<file> saved" note shows under the header, Open goes to `/saved/file`, and the file is in Saved. Never register a real push token on a dev daemon; sending to a phone calls Expo. `daemon-e2e/send-to-device.e2e.test.ts` covers the daemon side with a recording push sender.

Existing foreign pins belong to the reconciliation fix in
[#6900](https://github.com/getpaseo/paseo/issues/6900). Desktop main-process window
selection is tracked separately in
[#6875](https://github.com/getpaseo/paseo/issues/6875).

On Android a notification that needs the owner can have its chat built before the
tap: [ready-at-push.md](ready-at-push.md).
