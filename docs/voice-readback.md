# Voice read-back

What Voice mode says on its own, besides what the agent passes to `speak`: question cards, permission prompts, and the text cleaning that every spoken string goes through. User-facing behavior is in `public-docs/voice.md`. This doc holds what the code can't tell you.

## Shape

- `VoiceSession` (`packages/server/src/server/session/voice/voice-session.ts`) reads a prompt the moment `session.ts` sees `permission_requested`. The agent does not have to call `speak`. Read-backs share one chain, so two prompts never talk over each other.
- A pending question card makes the next transcript an answer, not chat. The answer goes out through `agentManager.respondToPermission`, the same call the app's card uses, keyed by the question `header`.
- Speech never interrupts the agent's run (only the Stop button does), so a pending card is not dropped by the listener talking. Only the explicit Stop interrupts, and that drops the card.
- Permission prompts that are not question cards are read only. A misheard "yes" must never allow a command. The prompt stays pending while it waits (`pendingPermissionIds`): speech does not reach the agent as chat and gets a spoken reminder ("A permission prompt is waiting. Answer it on screen."). Chat would give the listener a second turn the agent never asked for. `permission_resolved` clears it.
- Everything spoken goes through `prepareTextForSpeech` (`speech-text.ts`). Activity-log entries keep the original text.
- A second device gets `reasonCode: "voice_active_elsewhere"` on `set_voice_mode_response`. The app maps it to a translated message. An old daemon sends only the raw text; the app shows that.

## Speed

`features.voiceMode.speechSpeed` (default 1.2, `resolveSpeechSpeed` in `speech-settings.ts`) is one provider-neutral number. `TTSManager` reads it through a getter at every sentence and passes it as `synthesizeSpeech(text, { speed })`; Kokoro (sherpa) and OpenAI each map it to their own parameter (OpenAI clamps to its 0.25 to 4 range). It is a per-call option on purpose: a speed in the local worker's engine key made every change load a second copy of the model. The key is in `SPEECH_LIVE_PATHS`, so saving it never rebuilds the speech providers (a rebuild restarts the worker and deafens a live session).

The cached "One sec." cue remembers the speed it was made at; a different speed makes it again, at the next voice-on and when a helper question starts (it has 1.5 s before it is due).

A local `tts.speed` or `PASEO_VOICE_LOCAL_TTS_SPEED` that predates the setting is the fallback until `speechSpeed` is saved.

## ElevenLabs and the local fallback

`features.voiceMode.tts.provider: "elevenlabs"` (or `PASEO_VOICE_TTS_PROVIDER=elevenlabs`) reads answers with ElevenLabs Flash v2.5. Code: `speech/providers/elevenlabs/`. It is a read-back provider only: `SpeechProviderIdSchema` stays `local | openai` for STT and turn detection, and `VoiceTtsProviderIdSchema` adds `elevenlabs`. Keeping them apart is what makes `PASEO_VOICE_STT_PROVIDER=elevenlabs` fail validation.

- **The keys are env only.** `ELEVENLABS_API_KEY` or `OPENROUTER_API_KEY` is read from the daemon's environment (`ELEVENLABS_VOICE_ID`, `ELEVENLABS_BASE_URL` and `OPENROUTER_BASE_URL` too). The persisted schema has no `apiKey` for this provider, so `config.json` refuses one, and the settings read reports only `hasApiKey` and which `route` it found. A systemd daemon gets them from a drop-in with `EnvironmentFile=`. The daemon only sees a key after a restart.
- **Two routes to the same voice, one class.** `selectElevenLabsRoute` (`providers/elevenlabs/config.ts`): `ELEVENLABS_API_KEY` set means `direct` (ElevenLabs' own streaming endpoint, one hop fewer); otherwise `OPENROUTER_API_KEY` set means `openrouter` (`POST {base}/audio/speech`, OpenAI-style, model `elevenlabs/eleven-flash-v2.5`, `response_format: "pcm"`); neither means no cloud voice. `ElevenLabsTTS.buildRequest` is the only place the two differ; timeouts, speed handling, errors and the fallback wrapper are shared. OpenRouter names its voices (`OPENROUTER_ELEVENLABS_VOICES` in the protocol package, copied from `GET /api/v1/audio/speech/models` on 2026-11-29), so on that route a saved or env voice that is not one of those names, such as the direct route's voice ID, is replaced by `sarah`, and the saved ElevenLabs model id is ignored. The app shows a name picker there and the free Voice ID field on the direct route. The route is reported only while ElevenLabs is the saved provider, so the picker appears after choosing ElevenLabs and saving once.
- **The daemon filters its environment.** `packages/server/src/server/config-environment.ts` keeps only listed variables; a new `ELEVENLABS_*` or `OPENROUTER_*` name has to be in that allow-list or the daemon never sees it. This hid the key in the first live run.
- **The wrapper decides the fallback, not `TTSManager`.** `initializeElevenLabsVoiceTts` returns `CloudWithLocalFallbackTts`: ElevenLabs first; on any failure (HTTP error, no first byte in 2 s, no data for 5 s, empty audio) that sentence goes to the local Kokoro voice, and so does everything for the next 30 s (`CLOUD_TTS_RETRY_AFTER_MS`). Then ElevenLabs is tried again. Time based, not per turn, so a transient outage does not lock the voice to Kokoro for good. One warn per failure streak, one info on recovery; nothing is spoken about it.
- **Kokoro is a required model while ElevenLabs is selected** (`providers/local/runtime.ts`), so it downloads and loads as the fallback. Voice readiness shows "unavailable" until it has downloaded. With no key the local voice speaks alone (one warn); with no local voice ElevenLabs speaks alone.
- **Speed.** ElevenLabs takes 0.7 to 1.2, on both routes. `ElevenLabsTTS` clamps the request and stretches the PCM by the remainder (`time-stretch.ts`, WSOLA, keeps pitch). At 1.2 and below there is no stretching. Quality of a large remainder (2.0 asks for 1.67) was not judged by ear.
- **Format.** PCM 24 kHz (`pcm;rate=24000`), buffered per sentence like the OpenAI provider.
- **The "One sec." cue** is cached per provider object, speed and voice. `CloudWithLocalFallbackTts.activeVoice()` says `cloud` or `local`; when it changes (an outage starts, or the 30 s rest ends) the next cue request makes the clip again, so a Kokoro cue does not outlive the outage.

## Checking it again

Needs a built daemon (`npm run build:server`), the local speech models in `~/.paseo/models/local-speech`, and a free port.

1. Start an isolated daemon: own `PASEO_HOME`, `PASEO_LISTEN=127.0.0.1:<port>`, `PASEO_RELAY_ENABLED=false`, `PASEO_VOICE_MODE_ENABLED=1`, and `daemon.mcp.injectIntoAgents: true` in its `config.json`. Run it as a supervised service, not a background job of your shell: the shell kills background jobs when the call ends, and the dev runner exits on that SIGTERM.
2. With `DaemonClient` (from `test-utils/daemon-client`), create a `mock` agent (`modeId: "load-test"`) and call `setVoiceMode(true, agentId)`.
3. Send `emit synthetic questions` (a 3-question card: two with options, one free text), `emit synthetic questions with links` (URLs and a Markdown link in the text) or `emit synthetic plan approval` (a plain permission prompt).
4. Collect `audio_output` frames and ack each with `audioPlayed(id)`. TTS splits text per sentence, so one question arrives as several groups. Wait until the audio has been quiet for a few seconds before you answer.
5. Answer by sending speech: synthesize a clip with `SherpaOnnxTTS`, add 0.5 s of silence before and 1.6 s after, and send it with `sendVoiceAudioChunk` (`audio/pcm;rate=24000;bits=16`).
6. Expect: each question read once, the answer heard in `transcription_result`, the agent `running` until the last answer, then `pendingPermissions` empty and the agent `idle`. For the plan prompt, expect the read-back; then speak, and expect the reminder "A permission prompt is waiting. Answer it on screen.", the prompt still in `pendingPermissions`, the agent still `running`, and nothing sent to the agent.
7. To hear what was spoken, write the captured PCM as a WAV and run `npm run speech:transcribe:local -- <file.wav>` in `packages/server`.

Speed: `client.patchDaemonConfig({ features: { voiceMode: { speechSpeed: 1 } } })` (null clears it) while voice is on. Send a message while a permission prompt waits (`emit synthetic plan approval`, then speak, paced in real time) and every utterance gets the same spoken reminder, so its audio length shows the speed (1.2 about 2.8 s, 1.0 about 3.2 s, 1.4 about 2.1 s on Kokoro). Expect no new "Local speech worker spawned" and no "Speech provider reconciliation" in `daemon.log` after the first sentence. In the app: Settings > Voice > Speaking speed, tap a step, reload, the step stays selected and `config.json` holds `features.voiceMode.speechSpeed`.

ElevenLabs without a key: `PASEO_VOICE_TTS_PROVIDER=elevenlabs` and neither `ELEVENLABS_API_KEY` nor `OPENROUTER_API_KEY`. Expect Kokoro read-back, one warn line in `daemon.log`, no spoken error. To exercise the cloud path without the real service, point `ELEVENLABS_BASE_URL` at a local HTTP stub that answers `POST /v1/text-to-speech/<voice>/stream` with raw PCM16 24 kHz, or (OpenRouter route) `OPENROUTER_BASE_URL` at one that answers `POST /audio/speech`; make it return 500 part way through and expect the later sentences from Kokoro and one warn. The key file for the real services is `~/.config/agent-home/stt-keys.env`; load it into the test daemon's environment only (from a script, since agents may not source it), never print it.

The OpenRouter sample rate is the one fact the stand-in cannot prove, because OpenRouter's docs do not state the PCM rate for this model; `SAMPLE_RATE` in `providers/elevenlabs/tts.ts` assumes 24 kHz. With the real key, send one sentence (`curl -H "Authorization: Bearer $OPENROUTER_API_KEY" -H "Content-Type: application/json" -d '{"model":"elevenlabs/eleven-flash-v2.5","input":"<sentence>","voice":"sarah","response_format":"pcm"}' https://openrouter.ai/api/v1/audio/speech -o s.pcm`) and listen: `ffplay -f s16le -ar 24000 -ac 1 s.pcm`. Too fast and high means the real rate is lower than 24000, too slow and deep means higher. Cross-check by length: bytes ÷ 2 ÷ rate should match the seconds the sentence takes to say. Also note the time to first byte; the 2 s first-byte limit is shared with the direct route.

ElevenLabs control in the app: boot the dev daemon with voice mode on in `config.json` and no `PASEO_VOICE_TTS_PROVIDER`, open Settings > Voice at 390×844, tap Speaking, then ElevenLabs. Expect three provider segments that fit, an info tip about the keys, and a Voice ID field. With the provider set by env and no key, the sheet shows an "API key missing" warning that names `ELEVENLABS_API_KEY` and `OPENROUTER_API_KEY`. The ElevenLabs segment only appears when the host reports `features.voiceElevenLabs`. The route row ("via OpenRouter" or "Direct to ElevenLabs") and the voice-name picker show after ElevenLabs is the saved provider, so choose it, save, and reopen the sheet; the Voice page row then reads "ElevenLabs · via OpenRouter". To check the OpenRouter picker, start the daemon with `OPENROUTER_API_KEY=x OPENROUTER_BASE_URL=http://127.0.0.1:<stub port>/api/v1` and no `ELEVENLABS_API_KEY`.

Two devices: hold voice on from a script client, open the web app at 390×844 on the same chat, tap Enable Voice mode. Expect "Voice is on for this chat on another device". The red "Failed to start voice mode" box under the composer is the dev-build console overlay and does not show in release builds.

Gotchas:

- A Metro dev server reuses the browser profile's `localStorage` for its origin. A stale host registry shows "Host is not connected"; clear storage and reload.
- Only the `speak` tool path needs a real agent that can call MCP tools. The mock provider never calls it, so the tool path is covered by `voice-session.readback.test.ts`, not by this route.
