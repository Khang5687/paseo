# Realtime voice

Realtime voice is the voice agent the composer swaps in for the text field: the panel with the volume meter, Black, mute, End voice, and, while the agent runs, the agent's Stop (`packages/app/src/components/realtime-voice-overlay.tsx`). The session itself runs in `packages/app/src/voice/voice-runtime.ts`, which holds the `paseo:voice` keep-awake for as long as voice is on. The daemon decides when speech becomes a turn (`packages/server/src/server/session/voice/`).

## End voice and Stop

Ending voice never cancels the run; only the agent's Stop does. Every voice-off path (the panel's hang-up button, the voice shortcut) goes through `stopRealtimeVoice` (`packages/app/src/composer/input/state.ts`), which only stops the voice runtime. The daemon's `set_voice_mode(false)` already waits for the run to end before it reloads the session without the voice prompt, so the run survives.

- The panel covers the composer toolbar, and with it the composer's Stop disc. So the panel shows that same element (the composer's `activeActionContent`) at its trailing edge while the agent runs. Keep it the composer's own control, not a copy: one Stop, one look, one cancel path.
- End voice is neutral (a hang-up glyph on `surface0`), not red. Red in the panel means Stop the agent.

Check route: start a long mock run (`paseo run --provider mock --mode load-test`), open it on web at 390×844 and tap Enable Voice mode. The panel shows Black, mute, End voice, and the red Stop. Tap End voice: the panel closes and the agent stays `running` (`paseo ls -a --json`). Start voice again and tap Stop: the agent goes `idle`, voice stays on, and Stop leaves the panel. At desktop width, Ctrl+Shift+D twice turns voice on and off and the agent stays `running`.

## When the mic listens

The mic listen mode (Settings, Voice, "Mic") is "Always on" or "Wake word". Always on hears every word, as voice always did. Wake word sleeps the mic while the agent works, so road noise and side talk never become messages. The daemon owns the state (`mic-flow.ts`), because it already owns the VAD and turns:

| State              | When                                                                                                           | The mic                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `listening`        | Always on, or busy in Wake word: you are talking, speech is playing, a held message or a short word is pending | Hears everything                                                                        |
| `asleep`           | A spoken message went out                                                                                      | Drops audio until the agent speaks or asks, or its run ends                             |
| `reply_window`     | The agent stopped speaking, voice turned on, or a wake                                                         | Hears speech for "Listen after reply" seconds (8 by default), at least 8 s after a wake |
| `waiting_for_wake` | The reply window ran out                                                                                       | Drops audio until a wake                                                                |

- A closed mic drops audio before the VAD and STT. No transcript costs, no stray sends. The daemon also clears the STT pre-roll and the detector when the mic closes, so sound from before the sleep never joins the next turn.
- The window closes 1 s after its length (`WINDOW_CLOSE_GRACE_MS`). The VAD confirms speech up to 800 ms after it starts; without the grace, a word started at the last second is cut.
- Speech that starts in the window keeps the mic open until its transcript is handled. An utterance that sends nothing (noise, a "Paseo, ..." question) starts a fresh window.
- A wake is `voice.wake`: a tap on the sleeping panel, a double-tap on the black screen, or the on-device wake word. It plays a soft two-note cue (`wakeCuePcm`, quieter than the send beep) only when it opened a closed mic or cut the agent's voice.
- The app opts in with `set_voice_mode` `micFlow: true`. Without it the daemon keeps the mic always on, so an app that cannot show or wake a sleeping mic never gets one.
- The panel shows the state in the meter's slot: "Asleep" or "Tap to wake" in place of the meter, and the countdown beside the meter in the window. The black screen shows the same state in dim words at the bottom. Always on shows nothing new.
- Spoken "stop listening" and other spoken commands need an open mic. From `asleep` or `waiting_for_wake`, wake it first or tap End voice.

Check route: start an isolated daemon with `features.voiceMode.listenMode: "wake"` and a mock or omp agent, open the chat on web at 390×844, and turn voice on while a fake mic streams 100 ms PCM frames with silence between clips (`docs/voice-send.md`, "Checking it again"). Say a message: after the beep and the hold the panel shows "Asleep", and a clip played while the agent works logs no `Voice VAD speech_started`. When the agent speaks the panel shows the meter again, then the countdown. Stay quiet: after the window plus 1 s it shows "Tap to wake" and clips are ignored. Tap it: the wake cue plays and a clip becomes a turn again. The daemon logs each change as `voice listen state` at debug level. Unit coverage: `mic-flow.test.ts` and the "VoiceSession mic flow" block in `voice-session.test.ts`.

## Talking over the agent

While the agent speaks, only a stop word cuts its voice. Any other speech (a passer-by, the radio, the agent's own voice coming back through the speaker) plays on and is never sent. The words live in `stop-words.ts` (`VOICE_STOP_PHRASES`): "Jarvis", "hey Jarvis", "wait", "stop", "hold on", and in Vietnamese "khoan", "dừng lại", "chờ đã", "thôi".

- The word must open what you say, after fillers like "uh" or "okay". "Wait, run the tests" stops the voice and sends "run the tests"; "Stop." alone sends nothing. "I said stop" does not stop it.
- The daemon matches on partial transcripts. Local voice STT decodes a whole utterance only at its end, so its session also decodes the first 2.5 s of each utterance every 300 ms and sends that as a partial (`sherpa-parakeet-stt.ts`); only the opening, because a stop word must open what you say and re-decoding a long utterance would hold the speech worker. With it the voice stops while you are still talking. OpenAI STT sends only a final transcript, so with it the voice stops after you finish the sentence.
- The daemon holds back `voice_input_state` `isSpeaking: true` while speech plays and sends it only on a match. The app already stops its player on that message, so an app without this change follows the same rule.
- Echo check: a match is ignored when its first words (the stop word and up to two after it) appear, in order, in the text being spoken (`opensWithEchoOfSpeech`). "Okay, stop the server" heard while the agent says it is its own voice. A partial of one word waits for the next word, since echo and your "stop" look the same until then. A final of one word is never echo: echo is running speech and comes with the words around it. So a bare "Stop." stops the voice once you stop talking, even when the agent's sentence holds "stop"; "Wait, run the tests" stops it at "wait, run".
- Speech that started over the agent's voice and goes on after it ends is your reply, unless three or more of its words came back in a row from what the agent just said. A short answer ("yes") that repeats an option it read still counts.
- The VAD confirm window is 300 ms while speech plays (`refreshSpeechConfirm`), so a lone "wait" is heard. Noise that passes the VAD costs a transcript and nothing else.
- A wake during speech stops it at once, in the app and on the daemon, and plays the wake cue. While speech plays the panel takes a tap even in Always on, and the double-tap that leaves the black screen counts as a wake.
- Stop words are spoken commands. In Wake word mode the mic hears them while the agent speaks, because speech playing keeps it in `listening`.
- A whole "stop listening" (`stop-listening.ts`) works over the agent's voice too, with or without a stop word in it: it cuts the voice and turns voice off. It is checked first, so "Stop listening." is never cut down to "listening." and sent.

Check route: same daemon and fake mic as above, Always on. Ask the agent for a long spoken answer. While it plays, stream a clip of other speech: playback goes on, the daemon logs "Speech over the agent's voice had no stop word; dropped", and no message is sent. Stream "wait, run the tests": the daemon logs "Stop word stopped the agent's voice" with `sinceSpeechStartMs`, the app goes silent, and "run the tests" is sent after the beep. Unit coverage: `stop-words.test.ts` and the "VoiceSession stop words while the agent speaks" block in `voice-session.test.ts`.

## Hey Jarvis

"Hey Jarvis" is the on-device wake word. It runs on the phone (Android) or in the browser (web, Electron), never on the daemon, so a sleeping mic sends no audio at all. A hit does two things: it sends `voice.wake` (`source: "wake_word"`), and while the agent speaks it stops playback on the device at once, the same way server speech does.

- The model is openWakeWord's `hey_jarvis_v0.1` with its shared mel and embedding models, in `packages/expo-two-way-audio/assets/wakeword/` (sources and hashes in its `README.md`). The weights are CC BY-NC-SA 4.0: fine for this personal build, not for a commercial one.
- The pipeline is ported, not the openwakeword-android library: that library opens its own `VOICE_RECOGNITION` recorder, and voice needs the one `VOICE_COMMUNICATION` recorder with echo cancellation. Android: `WakeWordDetector.kt`, fed from `AudioEngine.kt`'s capture loop with ONNX Runtime Android. Web: `wake-word-pipeline.ts` with `onnxruntime-web` (wasm, one thread), loaded only when the wake word starts. Both score 80 ms frames of 16 kHz PCM, the same three models in a row.
- Metro cannot bundle `onnxruntime-web` as shipped: ORT loads its wasm glue with `import(url)`, which Metro rejects, and the glue ends in a top-level `await`. `packages/app/babel-plugin-onnxruntime-web-glue.js` rewrites both. Without it the web app still builds, and the wake word fails at first use with "Failed to load the models". Check it after any `onnxruntime-web` upgrade.
- The detector hears only what the app captures. Muted capture is not fed.
- The app holds capture while the daemon says `asleep` or `waiting_for_wake` (`wake-word-controller.ts`), and keeps the last 3 s. On a hit it sends the audio from 160 ms before the hit (`WAKE_WORD_REPLAY_OFFSET_MS`), so "Hey Jarvis, list chats" said in one breath reaches STT as "list chats". The detector fires about 360 ms after "Jarvis" ends (median; 5th-95th percentile 260-470 ms). With the daemon's Parakeet STT on 96 clips, the command survived in 84 at 160 ms before the hit, 81 at 240 ms and 37 at the hit; at 320 ms before, Parakeet turned the "-vis" tail into a word ("Service list chats") and kept the command in only 56. Whisper is less fussy: 82 of 96 at 160 ms, none with "-vis" left.
- After a hit the app sends for up to 3 s even while the daemon still says `asleep`, because the daemon's wake answer may still be on its way.
- When the mic was already open, "Hey Jarvis" reaches STT with the rest. The daemon drops a leading "Hey/Hi Jarvis" from every transcript (`wake-word-text.ts`), so "Hey Jarvis, list chats" still runs the command and "Hey Jarvis" alone sends nothing. "Jarvis" without the greeting stays, since it may be a name.
- On by default at threshold 0.3: `features.voiceMode.wakeWord` and `features.voiceMode.wakeWordThreshold` (0.05-0.95). The Voice settings page has a switch; the threshold has no row. The switch shows when the host has `server_info.features.voiceWakeWord` and the device can run the detector (not iOS).

Measured offline with the same models in Python, at threshold 0.3:

| Case                                                                         | Result                                         |
| ---------------------------------------------------------------------------- | ---------------------------------------------- |
| Clean "Hey Jarvis", 432 clips, 36 synthetic voices (Kokoro, some accented)   | 100% wake                                      |
| Same in cafe noise at 15 / 10 / 5 / 0 dB SNR                                 | 100% / 100% / 98% / 80%                        |
| Same in car and street noise, 15 to 0 dB                                     | 99-100%                                        |
| Vietnamese-accent synthetic voice (VieNeu, 14 clips)                         | 36%                                            |
| Said over the agent's own voice (no echo cancellation) at 10 / 5 / 0 / -5 dB | 87% / 83% / 61% / 37%                          |
| False wakes, 14.5 h of talk, podcast and agent voice, clean and in car noise | 0.28 per hour (4), none from the agent's voice |
| "Hey Charles" / "Hey Travis" / "Jarvis, open the door"                       | wakes 100% / 67% / 50%                         |
| "Hey Davis", "Hey Marcus", "harvest", "serviced"                             | 0%                                             |

- 0.3 because lower thresholds woke no more often on the real phrase and fired more on sound-alikes, and 0.5 missed more in cafe noise. False wakes: 0.21 per hour at 0.4, 0.07 at 0.5.
- The Vietnamese-accent result comes from a synthetic voice that STT itself hears as "Hi Javi" or "Hi Chavis", so it does not predict a real speaker. Real speakers' clips should decide whether the wake word stays on by default.
- Cost: 3.2 ms per 80 ms frame (median) in Python ONNX Runtime on the Omen; 3.2-4.7 ms average on an x86_64 Android emulator. On Android, `getWakeWordStats()` returns frames, average and max ms, and dropped frames, and each hit logs them under the `WakeWordDetector` tag.

Check route: unit coverage is `wake-word-pipeline.test.ts` (the real models on a "Hey Jarvis, list chats" clip and a "Hey Davis" clip, in Node), `wake-word-controller.test.ts` (hold, replay, re-hold) and the "Hey Jarvis" block of `voice-runtime.test.ts`. On an Android emulator, start voice with `listenMode: "wake"`, let the mic go to "Tap to wake", then inject `fixtures/hey-jarvis-list-chats.wav` through the emulator's gRPC `injectAudio`: logcat shows `WakeWordDetector: Hey Jarvis score=…`, the daemon logs `Voice mic woken` with `source: "wake_word"`, and the transcript is "list chats". The emulator's capture often breaks a few seconds after voice starts (`pcmRead failure` in logcat, then silence): stop voice, inject a clip while nothing records, start voice, and inject right away. On web at 390×844, run Chrome with `--use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<wav>`, where the wav is 20 s of silence and then the same clip (the file starts when capture opens, and the mic needs those seconds to fall asleep). Voice on: the ORT bundle, its `.wasm` and the three `.onnx` files load, the state reads "Tap to wake", then the daemon logs `Voice mic woken` with `source: "wake_word"` and the transcript "List chats.".

## Black screen

Black covers the whole window in pure `#000` while voice keeps listening and speaking, so the phone can ride in a pocket. On OLED screens black pixels are off.

- The app must stay in front. Android pauses audio when the activity pauses, so dimming through the OS, locking, or leaving the app would end the session. The black screen is a modal over the app, and the voice keep-awake stops the screen from sleeping under it.
- Only a double-tap wakes it: two short, still taps within 300 ms of each other and close together (`packages/app/src/voice/black-screen-wake.ts`). A single tap, a long press, or a drag does nothing, because a pocket produces all three.
- Android back does not wake it. The modal has no `onRequestClose` for the same pocket reason.
- Escape wakes it on a hardware keyboard, and a screen reader's activate action wakes it.
- The state lives in the panel. Ending voice unmounts the panel, which ends black with it.
- In Wake word mode the black screen shows the mic state in dim words at the bottom ("Mic asleep while the agent works"), and the double-tap that wakes the screen also wakes a sleeping mic.
- The status bar is hidden while black. On Android the modal is its own dialog window, and React Native hides the bar only on windows it already knows, so the black screen calls `StatusBar.setHidden` after the modal's `onShow`. Called earlier, it hides the bar behind the dialog and the clock stays visible. Use the imperative call, not `<StatusBar hidden />`: the component resets the bar style when it unmounts, which overrides the theme's `SystemBars` (react-native-edge-to-edge) style and leaves white icons on the light theme. The Android navigation bar stays: hiding it needs immersive mode, which React Native does not expose.

Check route: start realtime voice in a chat, tap Black. The screen goes black, the status bar (clock, battery) is gone, and voice keeps going. Tap once: nothing. Double-tap: the panel is back with the status bar in its theme colors (dark icons on the light theme), and voice is still on. On Android, screenshot with `adb -s <device> exec-out screencap -p`; the black frame has no lit pixels except the navigation pill. On web at 390×844 the same taps work with the mouse, and Escape wakes it too.

## Waiting sound

While voice waits for the agent, the app repeats a soft two-beat tone: `voice-runtime.ts` `reconcileCue()` plays `thinking-tone.native-pcm.ts` (from `assets/audio/thinking-tone.wav`: two decaying 330 Hz thumps 0.7 s apart, about -22 dBFS peak, then silence to 3 s, repeating every 3.3 s) once the wait has lasted 1.5 s with nobody speaking. It is the only sound that repeats in voice mode; dictation plays none. The send beep is a different sound and plays once per utterance ([voice-send.md](voice-send.md)).

- The host setting `features.voiceMode.thinkingSound` (default **off**) allows it. The app reads it from the daemon config of the active host (`VoiceThinkingSoundSync` in `voice-context.tsx`) and hands it to `setThinkingSoundEnabled`. Flipping it while voice waits starts or stops the tone at once, and a tone that is playing is aborted.
- The row is gated on `server_info.features.voiceThinkingSound`. A host without the flag has no row and the tone keeps playing, as before. On a host with the flag, the tone stays off until the config has loaded, so a slow load never lets it through.
- The setting sits in `SPEECH_LIVE_PATHS`, so saving it does not rebuild the speech providers. The daemon never reads it; only the app does.
- The tone preview on the settings screen (Diagnostics > Test audio > Play test) ignores the setting.

Check route: isolated daemon with the `mock` provider (`modeId: "load-test"`, a slow model), web app at 390×844, voice on in a chat. Default: send a message and wait; no sound plays. Settings > Voice > Thinking sound on: the tone starts 1.5 s into the next wait. Off while it plays: it stops. Count plays through the audio engine's `play` calls (the runtime logs nothing), for example by wrapping `window`'s `AudioContext.createBufferSource` in the page.

## Other audio

Music and other apps keep playing, quieter, while voice or dictation holds the audio session, and go back to full volume when Paseo releases it ([Releasing the audio session when idle](mobile-testing.md#releasing-the-audio-session-when-idle)).

- Android: `AudioEngine.kt` asks for `AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK`. Android then lowers the other app's players itself. Two kinds of player are left to their app, which gets `AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK` and decides: players that mark their content as speech (a podcast app may pause instead), and AAudio players (Chrome lowers its own volume).
- iOS: `AudioEngine.swift` sets `.duckOthers` on the `.playAndRecord`/`.voiceChat` category.
- On Android, another app that takes full focus while voice runs (you press play in a music app) still ends voice: its focus loss raises the `blocked` interruption.
- Ducked music on the phone speaker still reaches the microphone, so loud music can sound like speech to turn detection. Earbuds avoid it.

Check route: on an emulator, play a song in YouTube Music or Chrome, start voice in Paseo, and run `adb -s <device> shell dumpsys audio`. The focus stack shows `sh.paseo.debug` with `gain: GAIN_TRANSIENT_MAY_DUCK` and the media app with `loss: LOSS_TRANSIENT_CAN_DUCK`, and the media app's player stays `state:started`. Stop voice: the media app's `loss` returns to `none`.

## Microphone

On Android the talk panel has a microphone button before Black. It lists the phone's mic and every connected headset (Bluetooth, BLE, wired, USB, hearing aid), plus Automatic. The pick is stored by the native module in Android `SharedPreferences` (`expo-two-way-audio`), so it holds across restarts and for dictation too, and applies each time the engine takes the communication route.

- A route key is `phone` or `<kind>:<productName>`. The key survives reconnects; a device with no stable name collides with another of the same kind and name, which is acceptable for a phone.
- A remembered device that is not connected is not an error: Android routing falls back to the automatic order (Bluetooth, then wired or USB, then the phone), and the Automatic row says which mic is missing. It is used again when it reconnects.
- On a phone-width panel the button is the mic's icon and a chevron, no name: with the name, Black, mute and Stop no longer fit (Stop was pushed off the panel at 412 dp). Wider panels show the name. Don't add text to the panel row without checking it at 390 dp.
- Android 12+ selects with `setCommunicationDevice`. Below that, a Bluetooth pick starts SCO and the phone pick turns the speakerphone on.
- The earpiece is left out: voice replies there are too quiet with the phone away from your ear.
- iOS, web and desktop show no button: the OS or browser owns the input choice. The app also hides it on an Android binary that predates the native functions.

Check route: start voice on an Android emulator or phone and tap the mic button. The sheet lists "Phone mic" (and any headset) with a check on the current pick and "Automatic · Android picks". Pick one: a "Mic: <name>" toast shows. `adb shell dumpsys audio` lists `sh.paseo.debug` under "Communication route clients" with the picked device. The native logic is covered by `AudioEngineTest` (`pickedMicrophoneIsRememberedByTheNextEngine`, `rememberedMicrophoneThatIsGoneFallsBackToAutomatic`), and the menu rows by `packages/app/src/voice/microphone-menu.test.ts`.

## Voice trace

The daemon writes every voice turn down, so a lost, split or cut-off message can be explained after the fact instead of guessed at. Read it with `paseo voice trace <agentId>` (one row per turn) or `paseo voice events <agentId>` (every event, in order). Both read local files, need no daemon, and take `--since 30m`, `--since 2h` or a time (default: the last 24 h). The agent id may be its first characters.

- Files: `~/.local/state/paseo/voice-trace/<YYYY-MM-DD>/<agentId>.jsonl`, one JSON object per line, local days. `PASEO_VOICE_TRACE_DIR` moves the folder; `XDG_STATE_HOME` moves its parent. Days older than 14 are deleted. The writer is `packages/server/src/server/session/voice/voice-trace.ts`.
- Turn audio: what speech-to-text got for each turn (the pre-roll and the speech) is saved as `<agentId>-audio/<HHMMSS-mmm>-<turn>.wav` in the same day folder, and the turn's `stt.final` line names it in `audio`. Past 5 GB of clips the oldest go first. **Settings > Voice > Keep turn audio** (`features.voiceMode.traceAudio`, on by default, gated on `server_info.features.voiceTraceAudio`) turns it off at once.
- `turn` is the first 8 characters of the turn id. Turn events: `vad.speech_start` (`pauseMs` since the last speech ended, `overAgentVoice`), `vad.speech_stop` (`speechMs`), `vad.smart_end` (the end-of-talk model's verdict), `stt.final` (`text`, `waitMs` from the end of speech, `partials`, `outcome: "timeout"` when the final never came), `turn.route` or `turn.dropped` with the reason, the send gate's `gate.*` lines, `stop_word` (`phrase`, `heard`), and `agent.send`.
- Events with no turn: `voice.on`, `voice.off`, `mic.state`, `wake` (`source`, `wasSpeaking`), and `tts.start`/`tts.stop`. `tts.stop.reason` says why the agent's voice stopped: `played`, `speech detected` (your talk started a turn), `new transcript: <words>`, `wake (<source>)`, `abort request` (the Stop button), or `speak tool call ended` (the agent's turn ended under its own speech).
- The send beep is `beep.sent` when it goes to the app and `beep.played` when the app acks it. `beep.unplayed` means its playback was released before any ack, and the reason says what released it; a later `beep.played` with `afterRelease: true` means the app played it anyway. A beep with no `beep.played` most likely never played. In `paseo voice trace` that shows as `sent, no ack` in the `BEEP` column.
- `agent.send` has the text and the agent, not a message id: a spoken message gets its id when the agent records it. Match it to the chat by time and text.
- Text and transcripts stay on the host. The trace never holds keys or tokens, and nothing uploads it.

Check route: on the daemon that runs voice, have a voice talk, then run `paseo voice trace <agentId> --since 15m`. Expect one row per turn with speech, pause and STT wait times, the beep column and the outcome chain (`chat → beep+hold → send: hold ended → sent`). For a single turn, `paseo voice events <agentId> --since 15m --json` and play the `audio` clip of its `stt.final` line. Without a phone, use the isolated daemon from [voice-send.md](voice-send.md#checking-it-again) with `PASEO_VOICE_TRACE_DIR` set, and stream `packages/app/src/voice/wake-word/fixtures/hey-jarvis-list-chats.wav` (16 kHz, so send `audio/pcm;rate=16000;bits=16`) between 1 s and 6 s of silence: one turn, "Hey Jarvis list chats", about 1.8 s of speech, and a WAV next to the trace. Skip `audioPlayed` and the beep column reads `sent, no ack`. Unit coverage: `voice-trace.test.ts`, the trace tests in `voice-session.test.ts`, and `packages/cli/src/commands/voice/index.test.ts`.
