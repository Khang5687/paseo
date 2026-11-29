# Voice send

How Voice mode decides that a spoken message is finished and sends it: the two send modes, the beep, the 2 s hold and the spoken "cancel". User-facing behavior is in `public-docs/voice.md`. This doc holds what the code can't tell you.

## Shape

- The gate lives on the daemon (`VoiceSendGate` in `packages/server/src/server/session/voice/send-gate.ts`), so an app that predates it still gets the behavior. The app only shows the setting.
- The send mode is the host setting `features.voiceMode.sendMode` (`auto` or `over`), read on every utterance. Changing it must not rebuild the speech providers: a rebuild restarts the local speech worker and the live voice session stops hearing. `SPEECH_LIVE_PATHS` in `daemon-config-store.ts` keeps it out of the rebuild.
- The app row is gated on `server_info.features.voiceSendMode`. Old hosts hide it.
- The beep is built on the daemon (`send-cue.ts`) and goes out as a normal `audio_output` frame with `isVoiceMode: true`, so old apps play it too. The 2 s hold starts when the beep is sent, not when it finishes playing.
- The beep is deliberately quiet: two soft sine notes (520 Hz, then 660 Hz), 180 ms, raised-cosine fades, RMS about -26 dBFS. Kokoro speech is about -22 dBFS RMS, and the old 880/1320 Hz beep at -15.7 dBFS read as shouting after every utterance. High pure tones sound louder than they measure, so keep new notes low-mid and keep it below speech level. `send-cue.test.ts` pins the level and the soft edges.
- `features.voiceMode.sendBeep` (default on) silences it. It is read at every utterance and sits in `SPEECH_LIVE_PATHS`, so it applies at once with voice on. Off skips only the sound: the hold, "cancel" and both send modes run unchanged. The app row is gated on `server_info.features.voiceSendBeep`.
- Speech that starts inside the hold keeps the message until its transcript arrives. A whole-utterance "cancel" drops it; anything else sends it at once and starts a new message. "cancel" inside a sentence is plain text.
- Command words are English only and must be the whole utterance (after "over" is stripped in over mode). Matching is in `send-words.ts`.
- Turning voice off sends a held message and drops over-mode text that never got its "over".

## Short words and the VAD

Silero VAD confirms speech only after it lasts `speechConfirmMs` (800 ms by default). A lone "over" (about 0.7 s) or "cancel" (about 0.8 s) never reaches that, so the turn is never started. The session drops the window to 300 ms (`SHORT_WORD_CONFIRM_MS`) through `setSpeechConfirmMs`, which reaches the worker's VAD session, while a short word is expected: a message is held, or over-mode text is waiting. When the app can move voice between chats ([voice-navigate.md](voice-navigate.md)) it also stays at 300 ms whenever no speech is playing, because "go back" or a chat name can come at any time. While speech plays it is 800 ms so noise does not barge in on playback. `VoiceSession.refreshSpeechConfirm` owns the rule.

A lone "cancel" said when nothing is held may therefore not be heard at all. That is fine as long as it is dropped: `voice-turn-controller.ts` keeps only the last 1.5 s of listening audio for STT (`STT_PREROLL_MS`) and streams the rest only once the VAD confirms speech. Before that change, every sound the VAD rejected stayed in the STT buffer and was glued onto the next message ("Cancel cancel cancel the build...").

## Smart end of talk

Setting `features.voiceMode.smartEnd` (default **off**, in `SPEECH_LIVE_PATHS`, app row gated on `server_info.features.voiceSmartEnd`). On, and only in the auto send mode, a turn ends when the speaker sounds finished, not after a fixed second of silence. Over mode keeps its fixed rule: it already waits for a spoken word.

Three signals, each in its own place:

1. **Smart Turn v3.2** (pipecat-ai/smart-turn, BSD-2) is an audio-only int8 model that reads the last 8 s of the turn. `SmartEndMonitor` (`speech/providers/local/smart-turn/`) lives inside the Silero VAD session in the speech worker, which already has the 16 kHz audio. After `SMART_END_PAUSE_MS` (300 ms) of quiet it asks once per silence. "Done" ends the turn at once. "Not done" waits for the backstop (`SMART_END_BACKSTOP_MS`, 2.5 s). Sound that resumes cancels the question; an answer that lands late is ignored. If the model or runtime fails to load or run, it logs once and the VAD uses the old 1000 ms rule.
2. **Word holds** (`session/voice/end-holds.ts`, applied in `send-gate.ts` on the final transcript). A message that ends on a connector, a number or a spoken wait is not sent: the gate keeps it silently (no beep) for `WORD_HOLD_MS` (4 s) from the transcript, so about 5 s of quiet in all, and joins whatever comes next into one message. When the time is up it goes through the normal beep and 2 s "cancel" window. The lists are fixed, in English and Vietnamese, and are the thing the owner is meant to correct (see `public-docs/voice.md`). A connector holds only when the transcript has no sentence-ending punctuation, because "rồi", "mà" and "cho" end finished Vietnamese sentences ("Được rồi."). The spoken waits ("wait", "hold on", "khoan", "chờ chút", "để anh nghĩ") hold even with a full stop. "over" at the end of an utterance sends at once and is not part of the message.
3. **The backstop** above, which is what limits a wrong "not done".

Why holds run on the final transcript and not the partials: Parakeet re-decodes the whole buffer every 350 ms or more, so a partial lags the audio, and the other STT providers differ. The gate already joins utterances for over mode, so holds reuse that.

Why `onnxruntime-web` and not `onnxruntime-node`: the node package is 566 MB installed with per-platform binaries; the web package is plain WebAssembly, so one build runs on every desktop platform. Only `ort.wasm.bundle.min.mjs`, `ort-wasm-simd-threaded.mjs` and `.wasm` (15 MB) are loaded; `electron-builder.yml` drops the other builds. The model bytes are read with `fs` and handed to the runtime, so nothing has to be copied out of the asar. The wasm runs on the worker's main thread for about half a second per pause on a loaded machine, so the worker does nothing else during that time. The packaged Mac and Windows builds have not been run with it.

Limits you can't see in the code: Smart Turn is weakest on Vietnamese (79.4% on its authors' set) and was not trained on mixed Vietnamese-English. On clean synthetic speech (edge-tts) it called 88-100% of mid-sentence pauses "done"; on two real human recordings it got 12 of 15 mid-sentence pauses right and 7 of 7 sentence ends. That is why the setting ships off.

## Checking it again

Needs a built daemon (`npm run build:server`), the local speech models in `~/.paseo/models/local-speech`, and a free port.

1. Start an isolated daemon as a supervised service: own `PASEO_HOME`, `PASEO_LISTEN=127.0.0.1:<port>`, `PASEO_RELAY_ENABLED=false`, `PASEO_VOICE_MODE_ENABLED=1`, `PASEO_NODE_ENV=development` (the `mock` provider needs it), and `PASEO_LOCAL_MODELS_DIR=$HOME/.paseo/models/local-speech`. See [voice-readback.md](voice-readback.md#checking-it-again) for why it must be a service.
2. With `DaemonClient` (from `test-utils/daemon-client`), create a `mock` agent with `modeId: "load-test"` and `model: "e2e-fast-stream"`, so each message starts its own turn and shows in the timeline as a `user_message`. Set `patchDaemonConfig({ features: { voiceMode: { sendMode } } })`, then `setVoiceMode(true, agentId)`.
3. Stream microphone audio without gaps: 100 ms frames of `audio/pcm;rate=24000;bits=16` in real time, silence when nobody talks. Splice speech clips synthesized with `SherpaOnnxTTS` into that stream. Without continuous silence after a clip the VAD never ends the turn.
4. Watch `audio_output`: the beep is one group of 0.18 s; spoken replies are longer. Ack every group with `audioPlayed(id)`. Poll `fetchAgentTimeline(agentId, { direction: "tail" })` for `user_message` items; their text sits inside `<spoken-input>`.
5. Expect, in auto mode: a beep about 1 s after the clip ends, the message in the timeline about 2 s after the beep; "Cancel." said about 0.5 s after the beep drops it and the voice says "Cancelled."; "Cancel." 2.6 s after the beep is too late and the message stays sent; "The game is over." is sent as text. In over mode: "Let's go over the plan." gives no beep; "Then fix the tests, over." sends both utterances joined, without "over"; "Cancel." after that beep drops it. With **Send beep** off there is no beep group at all, the message still goes after the hold, and "Cancel." in the hold still drops it.
6. Smart end of talk: `patchDaemonConfig({ features: { voiceMode: { smartEnd: true } } })` with voice on. The first start loads the model (about 2 s); look for `Smart Turn verdict` lines in `daemon.log` at debug level and for no "Smart Turn model failed to load". Splice a clip that ends on a connector ("Run the unit tests for the server package and"), 1.5 s of silence, then "tell me which ones are failing.": expect ONE `user_message` with both parts, and no beep until the second part is transcribed. A finished sentence ("Fix the login bug.") should beep about 0.7 s after it ends instead of about 1.4 s. Missing-model check: remove `smart-turn/assets/*.onnx` from the build, restart, and expect one warning and the old 1.4 s timing. `smartEnd` off or over mode gives today's behavior. Clean text-to-speech clips make the model say "done" at almost every pause, so judge its pause handling on real speech, not on synthetic clips.
