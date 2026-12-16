# Voice attach media

How a spoken "attach a photo" opens the photo picker and sends the picks with the next spoken message. User-facing behavior is in `public-docs/voice.md`. This doc holds what the code can't tell you.

## Shape

- The daemon reads the command; the app opens the picker. `VoiceSession.routeUtterance` (`packages/server/src/server/session/voice/voice-session.ts`) matches the whole utterance with `isAttachMediaCommand` (`voice-attach-media.ts`, fixed English and Vietnamese words, no model) and calls `host.pickMedia`. `VoiceSessions` (`voice/index.ts`) sends `voice.attach_media.request` to the socket that has voice and waits for `voice.attach_media.response` from that socket only.
- Both sides are gated. The host advertises `server_info.features.voiceAttachMedia`; the app then sends `attachMedia: true` in `set_voice_mode`. Without the flag the words go to the agent, so an old app never gets a request it cannot answer.
- The app uploads before it answers. The answer carries `uploaded_file` attachments that already sit in `$PASEO_HOME/uploads/`, and the daemon keeps them until the next spoken message, which `sendSpokenInput` sends with them. They do not go into the composer draft: the daemon owns the voice send, and a draft lives on one device, which may not be the one that picked.
- Voice off, or voice moved to another chat, drops a pick that has not been sent and ignores an answer that comes later.

## The mic while the picker is open

The app cannot pause its mic on Android: the picker is another activity, and the app may be paused or killed while it is open. So the daemon drops every utterance while a pick is open, and the picker itself cannot hear anything. A picker left open for 10 minutes (`MEDIA_PICK_TIMEOUT_MS`) counts as nothing picked, so voice never stays deaf for good.

## Pictures and videos

- Pictures go the image button's way: `normalizePickedImageAssets` (downscale and re-encode on native), stored, uploaded with `role: "image"`. The voice send resolves its prompt with `resolveAgentPrompt`, like a typed send, so the agent gets real image blocks.
- Videos go the file button's way: uploaded as plain `uploaded_file`. The agent opens the path with its own tools. No provider here takes video input as a content block, so this is the whole path; it needed no protocol or provider change.
- With picks, the voice send labels them the way the composer does (`spokenAttachmentRefs`: `Image #1`, `File #2`) and passes a `messageId`, so the daemon records the message itself, as for a typed one: the chat shows the photo's thumbnail and a chip with the video's path, and the prompt carries a `[File #2]: <path>` note.
- The upload limit chosen in Settings > General is checked in the app. A video over it is refused by `fileSize` before it is opened, and an allowed one is read in ranges as it uploads, so a long clip never sits whole in memory. The names left out come back in `tooLarge`; the daemon says "over the upload limit" with no number, since each device has its own limit, and the app shows a toast per file with the size.

## Platforms

| Platform           | Picker                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Android            | expo-image-picker, `mediaTypes: ["images", "videos"]`, multi-select.                                                                             |
| iOS                | The same call (PHPicker). Not checked on a device.                                                                                               |
| Desktop (Electron) | The desktop file dialog, filtered to picture and video extensions. Opens at once.                                                                |
| Web                | A browser opens a file dialog only inside a tap, so the app shows a toast with **Choose**. Letting the toast go (60 s) counts as nothing picked. |

## Checking it again

The daemon side runs without a phone: a script plays the app. It needs a built daemon (`npm run build:server`), the local speech models, and a free port.

1. Start an isolated daemon: `PASEO_HOME=/tmp/attach-home PASEO_LISTEN=127.0.0.1:<port> PASEO_RELAY_ENABLED=false PASEO_VOICE_MODE_ENABLED=1 PASEO_LOCAL_MODELS_DIR=~/.paseo/models/local-speech npm run start --workspace=@getpaseo/server`.
2. In a script, connect a `DaemonClient` (`packages/server/dist/server/server/test-utils/daemon-client.js`), create a `mock` agent, and call `setVoiceMode(true, agentId, { attachMedia: true })`. Stream mic audio with `sendVoiceAudioChunk` (24 kHz PCM; synthesize the words with the local Kokoro TTS).
3. Say "Attach a photo." You should see `voice.attach_media.request` and hear "Opening photos." Answer with `answerVoiceAttachMedia({ requestId, attachments })`, using files uploaded with `uploadFile` (the image with `role: "image"`).
4. You should hear "Attached 2. Say your message." Say a sentence. The agent's timeline gets one `user_message` with the photo under `images` and the video under `attachmentFiles` as `File #2`. Words said while the request was open never reach the timeline.
5. Answer a second request with no attachments: you should hear "No photos attached."

On a phone: turn voice on, say "attach a photo", pick a photo and a video in the system picker, then say a sentence. The chat shows the message with the photo and the video's chip.
