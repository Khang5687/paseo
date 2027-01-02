---
title: Voice
description: Configure local-first ONNX or OpenAI speech models for dictation and hands-free voice mode in Paseo.
nav: Voice
order: 16
category: Features
---

# Voice

Paseo includes built-in voice support for dictating prompts into the composer and holding hands-free voice mode conversations with your coding environment.

Voice is local-first. You can run speech recognition and synthesis completely on your own machine with local ONNX models, or configure OpenAI (or any OpenAI-compatible endpoint) per site, or ElevenLabs or Mistral Voxtral for the spoken voice and for listening. For voice mode reasoning and orchestration, Paseo reuses any agent provider already installed and authenticated on your host.

## How voice works

- **Speech I/O:** dictation speech-to-text (`features.dictation.stt`), voice mode listening (`features.voiceMode.stt`), and voice mode speaking (`features.voiceMode.tts`) each choose `local`, `openai`, `elevenlabs`, or `mistral` independently. Turn detection is always local.
- **Local speech runtime:** ONNX models executed on CPU by default.
- **Voice mode conversation:** the chat's own agent, reloaded with a voice prompt. It answers aloud by calling the [`speak`](/docs/reference/mcp#speak) tool.
- **Tooling path:** `speak` is part of the [Paseo tools](/docs/reference/mcp). Providers with a native tool interface (OMP) receive it directly; the others receive it through the Paseo MCP server.

Voice mode needs **Enable Paseo tools** on (**Settings → Host → Tools & prompts**, or `daemon.mcp.injectIntoAgents: true`). Tool injection is off by default. With it off, the agent has no `speak` tool, so Paseo refuses to start voice mode and shows why. A provider with `paseoTools.enabled: false` is refused the same way.

Dictation is enabled by default. Voice mode stays off until you turn it on in **Settings → Host → Voice** or set `features.voiceMode.enabled` to `true`.

## Talking while the agent works

You can start voice mode while the agent is running, and talk at any time. With the mic on **Wake word**, wake it first while the agent works (see [When the mic listens](#when-the-mic-listens)).

- While the agent speaks, only a stop word cuts its voice: "Jarvis", "hey Jarvis", "wait", "stop", "over", "hold on", or in Vietnamese "khoan", "dừng lại", "chờ đã", "thôi". Say it first: "wait, run the tests" stops the voice and sends "run the tests"; "stop" alone only stops it. A tap on the voice panel, or the double-tap that leaves the black screen, also stops it. The agent keeps working either way.
- Anything else you say while the agent speaks is kept, and goes to the agent a second after its voice ends, or at the front of your next message if you talk again first. One or two words ("yeah", "okay sure") are ignored, and so is the agent's own voice coming back through the speaker.
- When you finish speaking, your message joins the agent's running turn, the same as a typed message sent with the **Steer** send behavior. If the agent is idle, it starts a turn.
- To stop the agent, press **Stop**, the red square. While voice is on and the agent runs, it sits at the end of the voice panel. Speaking never stops the agent, and neither does ending voice: the hang-up button and the voice shortcut only turn voice off.
- Voice mode gives the agent a voice prompt and a `speak` tool by reloading its session, and a reload ends a running turn. If you start voice mode during a run, Paseo waits for the run to finish and then applies them. Until then your messages reach the agent without the `speak` tool, so it answers in normal chat messages instead of speaking. Turning voice mode off during a run waits for the run to finish in the same way.

## Sending a message

Pick how a spoken message is sent in **Settings → Host → Voice → Send**:

- **By itself** (the default): the message goes once you stop talking for about a second. End with the word "over" to send it right away, with no beep and no wait; the word itself is not sent.
- **Say "over"**: Paseo keeps listening across pauses until you end with the word "over". The word itself is not sent. It counts only as the last word, so "go over the plan" or "overall" never send.

When a message is ready you hear a short, soft beep. Turn it off with **Settings > Voice > Send beep**, or set `features.voiceMode.sendBeep` to `false`. The pause stays, so "cancel" works the same, just without the sound. The row appears once the host runs a version that supports it. For about two seconds after it, say "cancel" (or "cancel that") to drop the message, and Paseo answers "Cancelled." Keep talking instead and your new words join the same message, which beeps again when you pause; one long talk with pauses arrives as one message. A voice command (like "go to fitup" or "Paseo, ...") sends the waiting message first. In "over" mode, new words after the beep send the message at once and start the next one. Only the whole phrase cancels: "cancel the build" is sent as a message. With nothing waiting, "cancel" gets "Nothing to cancel."

"Over" and "cancel" are English words whatever language you speak. Turning voice mode off sends a message that was already waiting to go. Words still waiting for "over" are not sent and not lost: they land in the chat's message box, for you to send, edit or delete. Saying "stop listening" drops them instead. While words wait for "over", the voice bar shows "Say 'over' to send", and after 8 seconds of quiet Paseo says "Say over to send." once. Speech-to-text often mishears "over"; "ober", "oba" and "ova" at the end count as "over" too. The **Send** row appears once the host runs a version that supports it.

## The waiting sound

While you wait for the agent in voice mode, the app can play a soft two-beat tone, like a heartbeat, that repeats every few seconds. It is **off** by default. Turn it on with **Settings > Voice > Thinking sound**, or set `features.voiceMode.thinkingSound` to `true`. The change applies at once, even in the middle of a wait. The row appears once the host runs a version that supports it; a host that does not have it keeps playing the tone.

## Smart end of talk

Turn on **Settings > Voice > Smart end of talk**, or set `features.voiceMode.smartEnd` to `true` (it is off by default). It works in the **By itself** mode only; "Say over" keeps working as before. Instead of waiting a fixed second, Paseo listens for whether you sound finished: a short pause after a finished sentence sends in about 0.7 s, and a pause where you sound like you are still thinking keeps listening, up to 2.5 s. If the model cannot be loaded, Paseo logs it once and uses the fixed second. The change applies from your next sentence, even while voice is on.

Paseo also keeps your message when its words say you are not done. After one of these as the last word, with no full stop, it waits about five seconds in all for more and joins what you say next into the same message:

- English: and, but, so, or, the, a, to, with, because, number, and a number written in digits last (like "42").
- Vietnamese: và, rồi, là, mà, thì, nhưng, với, của, cho, số.

These words hold even with a full stop: wait, hold on, hang on, let me think; khoan (đã), chờ / đợi chút / đã / tí, để anh / em / tôi / mình nghĩ (đã / chút / tí). "I can't wait." does not hold. The lists are fixed. A word like "rồi" or "mà" can also end a finished sentence ("Được rồi."), which is why a full stop cancels the hold for the connector words. If a word on these lists gets in your way, or one is missing, tell us and we change the list. Saying "over" at the end still sends at once, and "cancel" still works in the two seconds after the beep. The audio model that judges pauses is weakest on Vietnamese, so check how it feels for you before leaving it on. The row appears once the host runs a version that supports it.

## Turning voice off by voice

Say "stop listening" by itself and voice turns fully off, the same as the hang-up button. Paseo says "Voice off.", closes the microphone, and the agent keeps working. Voice stays off until you turn it on again.

- English: "stop listening", "stop listening to me", "voice off".
- Vietnamese: "tắt nghe", "đừng nghe nữa", "tắt giọng nói".

It works in every state: while a message waits out its two seconds (that message is dropped, not sent), while Paseo waits for your "yes", and while the agent is speaking. Only the whole phrase counts: "I told it to stop listening for events" is sent as a message. It needs an app and host that support it.

## When the mic listens

Pick when the mic listens in **Settings → Host → Voice → Mic**:

- **Always on** (the default): the mic hears everything you say while voice is on.
- **Wake word**: the mic sleeps after your message goes out, so traffic and people around you never become messages. It opens when the agent speaks or asks you something, and stays open for a few seconds after it stops (**Listen after reply**: Off, 5, 8 or 15 seconds; 8 by default). Speech that starts in that time is heard to the end. After that, tap the voice panel (or double-tap the black screen) to wake it; a soft two-note tone says it is listening again.

The panel shows "Asleep" while the agent works and a countdown while it is your turn. A sleeping mic hears nothing, spoken commands included, so wake it before you say "stop listening" or "go to". In config they are `features.voiceMode.listenMode` (`"always"` or `"wake"`) and `features.voiceMode.replyWindowSeconds`. Both rows appear once the host runs a version that supports them.

## Hey Jarvis

Say **"Hey Jarvis"** to wake a sleeping mic without a tap. Say it in one breath with your message ("Hey Jarvis, list chats") and the message goes through without the wake word. Say it while the agent speaks and the agent stops talking at once.

The wake word listens on your phone or in your browser, not on the host, so a sleeping mic still sends nothing. It works on Android, web and desktop; iOS does not have it yet. Turn it off with **Settings → Host → Voice → Wake word: "Hey Jarvis"**, or set `features.voiceMode.wakeWord` to `false`. `features.voiceMode.wakeWordThreshold` (0.3 by default, 0.05 to 0.95) sets how sure it must be: lower wakes more easily and more often by mistake. Names that sound close, like "Hey Charles" or "Hey Travis", can wake it too.

The wake word model is openWakeWord's "hey jarvis", licensed CC BY-NC-SA 4.0 (non-commercial).

## Moving between chats

Say a command by itself, as the whole sentence, and voice moves to another chat without a tap:

- **"Go to fitup"**: opens that project's chat and keeps voice on there. When the project has more than one chat, Paseo reads up to five chat names, newest first, and asks "Which one?". Answer with a name ("food scan") or a number ("the second one"). Words that name no chat get "No chat called that." and are not sent anywhere.
- **"Go to fitup food scan"**: names the project and the chat in one go. In the project you are in, the chat name alone works too ("go to food scan").
- **"List chats"** or **"Which chats"**: reads the chats of the project you are in, then waits for your pick the same way.
- **"Go back"**: returns to the chat voice was on before, on whichever host it is.

Once voice is on in the new chat, Paseo says where you are ("fitup, food scan."). Commands play no beep and need no "over". Names match loosely: "fit up" finds FitUp, and a part of a long chat title is enough. A sentence that starts with "go to" but names no project or chat ("go to the auth module and add logging") is sent to the agent as usual. A chat is a top-level agent that is not archived; subagents are not listed. The commands are English words, and they need an app and host that support them.

"Go to" looks on every host the app is connected to. When the chat is on another host, Paseo names the host as you arrive ("fitup on Mac, gym log."). When two hosts have a project of the same name, Paseo asks "fitup on Omen or on Mac?"; answer with the host's name or "the second one". When the only match is on a host that is offline or asleep, Paseo says so ("groceries is on Mac, which is offline.") and voice stays where it is. Host names are the names the hosts have in the app. "List chats" reads the project you are in, on the host you are on.

## Attaching photos and videos

Say **"attach a photo"** by itself, and Paseo opens your photo picker on the chat voice is on. It says "Opening photos." and stops listening while the picker is open. Pick one or more photos or videos. Paseo says "Attached 2. Say your message.", and your next spoken message goes to the agent with them. Close the picker without picking and Paseo says "No photos attached."

- Other phrases work too: "send a picture", "add a video", "attach photos", "gửi ảnh", "đính kèm ảnh", "gửi video". Only the whole sentence counts: "send a picture of the bug to Bob" goes to the agent as words.
- The agent sees photos as images. A video reaches it as a file on the host, the same as a file from the attach button: the agent gets its path and can open it with its own tools. Most agents cannot watch a video directly.
- Each file can be up to 50 MB. A bigger video is left out, and Paseo says so out loud and in a message on screen.
- On a phone the system picker opens at once. In the desktop app a file dialog opens, showing pictures and videos. In a browser, tap **Choose** on the message that appears, because a browser only opens a file dialog after a tap.
- Turning voice off or moving to another chat drops photos you picked but have not sent yet.

## Asking Paseo

Start a sentence with "Paseo," and a pause, and Paseo answers it out loud instead of sending it to the agent:

- "Paseo, which chats are waiting on me?"
- "Paseo, what's going on in fitup?"
- "Paseo, what did the agent just say?"

The answer comes from a separate small model that reads your chats on this host: their names and state, what waits on you (approvals, question boxes, open questions), and the last messages of the chat you are in and of a chat you name. It answers in a few short sentences. When it takes more than a moment, Paseo says "One sec."; when it has no answer within 20 seconds, "Sorry, no answer."

Paseo can also do four things for you:

- "Paseo, tell the food scan chat to add a loading spinner." sends that message to the chat. It joins a run in progress instead of stopping it.
- "Paseo, approve the plan in release beta." answers the approval or question box that chat waits on. For a question box, say the option ("go with Redis"). A box with several questions is answered in the app.
- "Paseo, start a new chat in notes and ask it to sum up today's work." starts a chat in that project with the same provider, model and mode as its newest chat, and sends the message.
- "Paseo, stop the long build chat." stops that chat's run.

Paseo reads the action back first ("Send to fitup, food scan redesign: add a loading spinner. Okay?") and does it only when you say yes: "yes", "yeah, go ahead", "sure", "do it", "send it". "No", "wait" or "cancel" drops it. Anything else gets one "Should I send it? Say yes or no."; a second unclear answer, or about 8 seconds of quiet, drops it. Dropped actions get "Okay, not doing it.", and nothing you say while Paseo waits for the yes reaches any chat. When you name a project with more than one chat, Paseo asks which one first. The model only suggests the action; Paseo checks the chat exists and runs it itself. Actions reach chats on the same host only.

The pause matters: "Paseo app crashes on start" has none and goes to the agent as usual, and so does a sentence with "Paseo" in the middle. Say "Paseo." alone and Paseo answers "Yes?"; your next sentence is the question. A move command after the name still moves ("Paseo, go to fitup").

Pick the model in **Settings > Voice > Answers "Paseo, …"**, or set `features.voiceMode.sideHelperModel` to `<provider>/<model>`. The default is `omp/anthropic/claude-haiku-5-5`. Each question is one model call with up to about 6,000 tokens of chat data, so it counts against that provider's usage. The row appears once the host runs a version that supports it.

### Asking a chat by the way

"Paseo, ask food scan why is the scan slow?" asks that chat a side question without stopping it. A read-only copy of the chat answers, and Paseo reads the answer out. The question and answer also show in the chat's **By the way** panel. Name the chat like you would in "go to" ("fitup", "fitup food scan", or "this chat"); a comma after the name helps when the question starts with a word that could be part of it.

- Within 2 minutes of an answer, start with "and…" or "what about…" ("and the cache?") to follow up with the same copy. "Paseo," in front works too.
- Say "new question" to start a fresh topic in the same chat: "new question, who wrote the cache?", or "new question" alone and then the question.
- The first answer reads the whole chat, so it can take a while. Paseo says "One sec." first; after 2 minutes it stops waiting and says the answer will be in By the way.
- Long answers are cut after a few sentences; the rest is in the panel.
- After 2 minutes, "and…" is plain talk for the agent again.

## Speaking speed

Paseo reads answers at 1.2x by default. Pick **Normal**, **1.2x** or **1.4x** in **Settings > Voice > Speaking speed**, or set `features.voiceMode.speechSpeed` (a number from 0.5 to 2, 1 is normal). The change applies from the next sentence, even while voice is on. The same value drives every speech provider: the local voice and OpenAI both get it, so it carries over when you change the voice provider. A local `features.voiceMode.tts.speed` or `PASEO_VOICE_LOCAL_TTS_SPEED` set before this setting existed is used until you pick a speed. The row appears once the host runs a version that supports it.

With ElevenLabs the speed is also applied from the next sentence; see [ElevenLabs voice option](#elevenlabs-voice-option) for the 0.7x to 1.2x limit.

## Dictation follows voice mode

Dictation in the message box uses the same speech-to-text as voice mode's listening unless you give it its own. In **Settings > Voice > Dictation > Speech-to-text** this is **Same as voice mode**, the first choice and the default. It takes everything voice mode's listening has: provider, model, language, and with ElevenLabs Scribe or Mistral Voxtral the word list and the local model behind it. Change listening and dictation changes with it, also while voice mode is off. Only how the mic records stays separate.

In config this is `features.dictation.stt` unset, or `{ "provider": "voice" }` (`PASEO_DICTATION_STT_PROVIDER=voice`). Any other provider there gives dictation its own speech-to-text, as before. While dictation follows, the dictation-only env vars `PASEO_DICTATION_LOCAL_STT_MODEL` and `PASEO_DICTATION_LANGUAGE` give way to their voice mode ones.

## Word files

Speech-to-text gets names wrong. Put yours in a plain text file and Paseo tells speech-to-text to expect them, and tells **Clean up my words** how to spell them. It works for voice mode and dictation, with ElevenLabs Scribe or Mistral Voxtral. Local speech takes no word list, so there only cleanup uses the files.

One entry per line, most important first:

```text
# Right word: what it gets written as instead
Pepetools: peppy, pepe
Maddisons
# never send or suggest this one
!Jarvis
```

- **Project words** go in `.agents/voice-terms.txt` at the root of a git repository. A chat working in that repository uses them.
- **Words for every chat** go in one shared file that you name in `config.json`:

```json
{
  "features": {
    "voiceMode": {
      "terms": { "sharedFile": "/home/me/voice-terms.txt" }
    }
  }
}
```

`terms.projectFile` changes the project file's path inside a repository. An edit to a word file applies without a restart. Project words come first, then shared words, then the built-in list and `keyterms`; when the list is too long for the provider, the end is left out.

The "written instead" forms are used by **Clean up my words**, which replaces one only when the sentence clearly means your word.

## Edits of dictated text

When you dictate into the message box, fix the text, and send, the host keeps what you changed, so speech-to-text can be improved from your own corrections: the words it wrote, the words you sent instead, and up to six words around them. It does not keep the whole message, what you only typed before or after the dictation, or more than five words in a row that you only added or only removed. For a message you mostly rewrote, it keeps only the word counts. It adds nothing to a word file by itself.

The notes stay on the host, one file a day in `~/.local/state/paseo/voice-edits/`, for 14 days, and are never sent anywhere. Turning off **Settings > Voice > Keep turn audio** also stops them.

## Local speech

Local speech defaults to `parakeet-tdt-0.6b-v2-int8` for speech-to-text and `kokoro-en-v0_19` (`speakerId: 0`) for text-to-speech.

Missing models for enabled features download automatically at daemon startup into `$PASEO_HOME/models/local-speech`. Only missing files are downloaded. Open **Settings → Host → Voice** to inspect each local model's size and language coverage, or to download and delete models manually.

### Local STT models and language support

| Model ID                    | Languages                                  |
| --------------------------- | ------------------------------------------ |
| `parakeet-tdt-0.6b-v2-int8` | English only (default).                    |
| `parakeet-tdt-0.6b-v3-int8` | 25 European languages, automatic detection |
| `whisper-base`              | 99 languages                               |

The `language` field is passed to speech-to-text sessions for both providers. Local recognizers currently detect the spoken language themselves, so setting `language` does not expand a model's supported languages. Set `features.dictation.stt.language` only when dictation has its own provider (see [Dictation follows voice mode](#dictation-follows-voice-mode)); leave it unset for automatic detection. When `features.voiceMode.stt.language` is omitted, Paseo uses the dictation language before falling back to `en`.

Default local configuration in `config.json`:

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v2-int8" }
    },
    "voiceMode": {
      "llm": { "provider": "claude", "model": "haiku" },
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v2-int8" },
      "tts": { "provider": "local", "model": "kokoro-en-v0_19", "speakerId": 0 }
    }
  },
  "providers": {
    "local": {
      "modelsDir": "~/.paseo/models/local-speech"
    }
  }
}
```

For multilingual local dictation, select a multilingual model such as `parakeet-tdt-0.6b-v3-int8` or `whisper-base`:

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": { "provider": "local", "model": "parakeet-tdt-0.6b-v3-int8" }
    }
  }
}
```

## OpenAI speech

Set `provider` to `openai` and configure credentials inline at each site that uses it. Dictation, voice mode listening, and voice mode speaking each own their own `apiKey`, `baseUrl`, and `model`:

```json
{
  "version": 1,
  "features": {
    "dictation": {
      "stt": {
        "provider": "openai",
        "apiKey": "sk-...",
        "model": "gpt-transcribe"
      }
    },
    "voiceMode": {
      "enabled": true,
      "stt": {
        "provider": "openai",
        "apiKey": "sk-...",
        "baseUrl": "https://api.openai.com/v1",
        "model": "gpt-transcribe",
        "language": "en"
      },
      "tts": {
        "provider": "openai",
        "baseUrl": "https://your-server/v1",
        "model": "tts-1",
        "voice": "alloy"
      }
    }
  }
}
```

| Provider | Speech-to-text fields                                           | Text-to-speech fields                       |
| -------- | --------------------------------------------------------------- | ------------------------------------------- |
| `local`  | `model`, `language`                                             | `model`, `speakerId`, `speed`, `numThreads` |
| `openai` | `apiKey`, `baseUrl`, `model`, `language`, `confidenceThreshold` | `apiKey`, `baseUrl`, `model`, `voice`       |

Fields other than `provider` are optional; omit `model` to use the provider's default. Local `numThreads` (1 to 32) sets how many CPU threads the local voice uses to speak. Without it Paseo uses half the CPU cores, at least 2 and at most 6. More threads make the first words start sooner; on a 12-core host, 6 threads instead of 2 cut the wait for the first sound from about 3.4 s to about 2 s. OpenAI `model` and `voice` fields accept custom IDs for OpenAI-compatible servers. Saved API keys are write-only in the app.

OpenAI discontinued hosted Text-to-Speech (`/v1/audio/speech` on `api.openai.com`) on January 6, 2027. For `features.voiceMode.tts` with `provider: "openai"`, Paseo requires a custom non-OpenAI `baseUrl` (either on the site or through `OPENAI_TTS_BASE_URL` / `OPENAI_BASE_URL`). Existing `config.json` files without a custom `baseUrl` remain readable, and Paseo reports text-to-speech as unavailable until you switch to `local` or set an OpenAI-compatible server URL.

A saved inline `apiKey` or `baseUrl` takes precedence over environment variables. When a saved `baseUrl` points to a custom OpenAI-compatible server (any host other than `api.openai.com`), Paseo uses only that site's saved `apiKey` (never falling back to `OPENAI_STT_API_KEY`, `OPENAI_TTS_API_KEY`, or `OPENAI_API_KEY`), omits `OpenAI-Organization` and `OpenAI-Project`, and allows running without an API key. Without a saved `baseUrl`, speech-to-text checks `OPENAI_STT_BASE_URL`, text-to-speech checks `OPENAI_TTS_BASE_URL`, and both fall back to `OPENAI_BASE_URL`; an env-provided custom URL can use env keys or run without one. For `api.openai.com` speech-to-text, Paseo checks `OPENAI_STT_API_KEY` and falls back to `OPENAI_API_KEY`.

On `api.openai.com`, speech-to-text defaults to `gpt-transcribe` and upgrades retiring model IDs (`whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, and dated snapshots) to `gpt-transcribe` at runtime without changing `config.json`. On custom `baseUrl` servers, Paseo keeps the configured `model` unchanged (or defaults to `whisper-1` when omitted). These credentials apply only to Paseo speech traffic.

Legacy `providers.openai` settings load automatically into OpenAI sites that lack inline values and migrate to the inline shape on the next save. A legacy key with no OpenAI site to receive it is dropped with a warning.

Under the configured OpenAI `baseUrl`, Paseo calls:

- Dictation STT: `/v1/audio/transcriptions`
- Voice mode STT: `/v1/audio/transcriptions`
- Voice mode TTS (custom OpenAI-compatible `baseUrl` required): `/v1/audio/speech`

## ElevenLabs voice option

ElevenLabs can read answers aloud in a fast cloud voice (Flash v2.5), either directly or through OpenRouter. To have ElevenLabs listen as well, see [ElevenLabs Scribe option](#elevenlabs-scribe-option).

Choose **ElevenLabs** under **Settings > Voice > Speaking**, or set `features.voiceMode.tts.provider` to `"elevenlabs"` (or `PASEO_VOICE_TTS_PROVIDER=elevenlabs`). The option appears once the host runs a version that supports it.

```json
{
  "features": {
    "voiceMode": {
      "tts": { "provider": "elevenlabs", "voice": "EXAVITQu4vr4xnSDxMaL" }
    }
  }
}
```

- **The key lives in the host's environment, and it picks the route.** Paseo reads `ELEVENLABS_API_KEY` (direct to ElevenLabs) or `OPENROUTER_API_KEY` (the same voice through OpenRouter) and never saves either in `config.json` or shows it in the app. If both are set, the ElevenLabs key wins, because it skips a hop. Settings says which route is in use ("Direct to ElevenLabs" or "via OpenRouter") and shows "API key missing" when the daemon finds neither. For a systemd daemon, put `ELEVENLABS_API_KEY=...` or `OPENROUTER_API_KEY=...` in a file, point the unit at it with a drop-in (`EnvironmentFile=`) and restart the daemon.
- **`voice`** is an ElevenLabs voice ID on the direct route; leave it empty for the default voice. On the OpenRouter route it is a voice name (`george`, `sarah`, `adam`, `alice`, `bella`, `bill`, `brian`, `callum`, `charlie`, `chris`, `daniel`, `eric`, `harry`, `jessica`, `laura`, `liam`, `lily`, `matilda`, `river`, `roger`, `will`), which Settings offers as a list, and anything else, a voice ID included, reads as `sarah`, the same voice as the direct default. `ELEVENLABS_VOICE_ID` overrides it on both routes. The list appears once ElevenLabs is the saved voice: choose it, save, and open Speaking again.
- **The local voice stands by.** If ElevenLabs cannot be reached (no key, no answer in 2 seconds, a stalled stream, an error from ElevenLabs or OpenRouter), Paseo reads that sentence in the local Kokoro voice and keeps using it for 30 seconds before trying ElevenLabs again. Nothing is read out about the failure; the host log gets one warning. Choosing ElevenLabs downloads the local voice model so it is ready. Until it has downloaded, voice mode shows as unavailable. With no key at all, the local voice does all the speaking.
- **Speaking speed still works.** ElevenLabs accepts 0.7x to 1.2x on both routes. A speed outside that range is set to the nearest limit at ElevenLabs, and Paseo stretches the audio by the rest without changing the pitch.

## ElevenLabs Scribe option

ElevenLabs Scribe (v3 Live) can do the listening: what you say in voice mode, and dictation in the message box. It streams, so live text keeps working, and it finds the language by itself, including a switch mid-sentence. It costs about $0.22 per hour of audio sent, plus a small extra for the word list.

Choose **ElevenLabs** under **Settings > Voice > Listening** (voice mode) or **Speech-to-text** (dictation), or set `features.voiceMode.stt.provider` or `features.dictation.stt.provider` to `"elevenlabs"` (or `PASEO_VOICE_STT_PROVIDER=elevenlabs`, `PASEO_DICTATION_STT_PROVIDER=elevenlabs`). The option appears once the host runs a version that supports it.

```json
{
  "features": {
    "voiceMode": {
      "stt": { "provider": "elevenlabs", "keyterms": ["Throwback32"] }
    }
  }
}
```

- **It needs `ELEVENLABS_API_KEY`** in the host's environment. OpenRouter has no live Scribe, so `OPENROUTER_API_KEY` does not work here. Settings shows "API key missing" when the daemon does not find the key, and the local model listens until it does.
- **The local model stands by.** If Scribe fails (no network, no credits, an error) or gives no answer within 3 seconds, the local model hears that turn instead, from its first word, so nothing you said is lost. Paseo then uses the local model for 30 seconds before it tries Scribe again. Choosing ElevenLabs downloads the local model so it is ready.
- **Dictation hears the whole recording again.** Live text is heard in pieces, and a word at the edge of a piece can come out wrong. When you stop dictating, Paseo sends the whole recording to Scribe v3 and its text replaces the live text. It takes a few seconds and costs about $0.20 per hour of audio on top of the live price. If that request fails or takes too long, you get the live text. Voice mode does not do this. It is on by default; turn it off with **Settings > Voice > Dictation > Hear the whole recording** or `features.dictation.wholeRecording: false`.
- **`keyterms`** are extra words Scribe should expect, such as names. Paseo already sends a short list (Paseo, Omen, Jarvis, subagent, worktree, fork, OMP, Claude, Opus, FitUp, Fretz, Codex, APK, daemon); yours are added to it, up to 100 words. [Word files](#word-files) do the same per project, without a restart.
- **`language`** sets one language, such as `"en"`. Leave it out to let Scribe detect it.
- **The voice trace says who heard each turn.** `stt.final` has `provider`, and a turn the local model heard after Scribe failed has an `stt.fallback` line with the reason.

## Mistral Voxtral option

Mistral's Voxtral (realtime 3.1) can do the listening too: voice mode and dictation in the message box. It streams, so live text keeps working. It listens for English and Vietnamese. Mistral charges about $0.48 per hour of audio sent.

Choose **Voxtral** under **Settings > Voice > Listening** (voice mode) or **Speech-to-text** (dictation), or set `features.voiceMode.stt.provider` or `features.dictation.stt.provider` to `"mistral"` (or `PASEO_VOICE_STT_PROVIDER=mistral`, `PASEO_DICTATION_STT_PROVIDER=mistral`). The option appears once the host runs a version that supports it.

```json
{
  "features": {
    "voiceMode": {
      "stt": { "provider": "mistral", "keyterms": ["Throwback32"] }
    }
  }
}
```

- **It needs `MISTRAL_VIBE_API_KEY`** in the host's environment, the same key **Clean up my words** uses. Settings shows "API key missing" when the daemon does not find it, and the local model listens until it does.
- **The local model stands by.** If Voxtral fails (no network, a refused key, an error) or stays silent for 4 seconds, the local model hears that turn instead, from its first word. Paseo then uses the local model for 30 seconds before it tries Voxtral again. Choosing Voxtral downloads the local model so it is ready.
- **`keyterms`** are extra words Voxtral should expect. They are added to the same built-in list as for Scribe.
- **`language`** sets one language, such as `"en"`, in place of the English and Vietnamese pair.
- **The voice trace says who heard each turn**, as with Scribe.

Voxtral can also be the spoken voice (TTS 3.1). Choose **Voxtral** under **Settings > Voice > Speaking**, or set `features.voiceMode.tts.provider` to `"mistral"` (or `PASEO_VOICE_TTS_PROVIDER=mistral`). It needs the same `MISTRAL_VIBE_API_KEY`. Mistral charges about $13 per million characters.

- **One voice for every language.** The default is Rob; Settings lists Mistral's preset voices. `voice` in `config.json` also takes a voice saved in your Mistral workspace.
- **Short Vietnamese lines can come out garbled**, mostly very short ones or ones full of English words. Setting `"model": "voxtral-mini-tts-3-0"` next to `provider` read Vietnamese much better in our test.
- **It starts later than ElevenLabs**, usually by half a second to a second and a half per sentence.
- **The local voice stands by.** If Voxtral fails or gives no audio within 3 seconds, Paseo reads that sentence in the local voice and keeps using it for 30 seconds. The voice trace has a `tts.fallback` line with the reason.
- **Speaking speed works**: Paseo speeds the audio up or slows it down without changing the pitch.

## What voice reads aloud

Paseo cleans text before it reaches the speech engine. Fenced code blocks are replaced by the words "Code block" (once per message), file paths shrink to their last segment, and URLs shrink to their host. Inline code keeps its words. The chat log keeps the original text. The voice prompt also tells the agent to answer first, in at most three short sentences, and to leave code and paths on screen.

When the agent asks you something, Paseo reads it as soon as it appears, without waiting for the agent to call `speak`:

- **Question cards** are read word for word, followed by the option labels. A card with several questions is read one at a time. While a card waits, your next spoken reply answers it instead of going to the agent as chat, and speaking does not interrupt the agent run that is waiting on the answer. Name an option ("Redis", "the second one"), or give a typed answer when the card takes free text. Say "repeat" to hear the question again, or "dismiss" to decline it. A reply that names no option on an options-only card is not guessed: Paseo reads the options again.
- **Permission prompts** are read aloud with "Answer it on screen". Voice never approves or denies them, because a misheard "yes" must not run a command. If you speak while one waits, Paseo reminds you to answer on screen. Your words are not sent to the agent, and the prompt stays open.

Voice mode runs on one device per chat. A second device that tries to start it sees "Voice is on for this chat on another device".

## Long talks

You can talk for minutes in one go. With local speech, Paseo turns your words into text in pieces while you talk, so the text is ready about a second after you stop, and the voice panel shows the words so far as they come in. If you turn voice off mid-sentence or the text never comes, the audio is kept on the host (see [The voice trace](#the-voice-trace)).

If you have talked for 10 seconds and Paseo has no words from you yet, the phone buzzes and Paseo says "I'm not getting your words." once. Check your mic or headset before you go on. Turn it off with **Settings > Voice > Warn when no words come**, or set `features.voiceMode.noTextWarning` to `false`. The row appears once the host runs a version that supports it.

When the mic wakes, the phone gives a short buzz along with the wake tone.

## The voice trace

The host writes down each voice turn and each message box dictation: what it heard, how loud the mic was, how long you paused, whether the beep played, and where your words went. Run `paseo voice trace <agentId>` on the host to see it, one row per turn, or `paseo voice events <agentId>` for every step. It keeps 14 days and never leaves the host.

By default it also keeps the audio of each turn, so a turn that came out wrong can be played back. Turn that off with **Settings > Voice > Keep turn audio**, or set `features.voiceMode.traceAudio` to `false`. Audio is capped at 5 GB, oldest first. The row appears once the host runs a version that supports it.

A turn whose words never arrived shows as `lost` with the reason. Run `paseo voice recover <agentId>` to turn the newest one back into text, `--turn <id>` to pick another, and `--send` to send the text to the agent.

In the message box, a dictation that fails keeps its audio on your device until you tap Retry or X, even if you close the app. A dictation of a few seconds that comes back with no words now says so ("The mic sent only silence" or "Speech-to-text heard no words") instead of leaving the box empty.

## Transcription prompt

With the OpenAI provider (including compatible servers), Paseo sends no transcription prompt by default. Whisper-family models treat `prompt` as transcript context, so instruction text can distort output or bias the detected language. Omitting it does not prevent every hallucination on silence or background noise.

To bias OpenAI dictation toward project vocabulary, export `PASEO_DICTATION_TRANSCRIPTION_PROMPT` before starting the daemon from that shell. An empty or whitespace-only value is treated as unset. Local providers ignore this variable, and voice mode never sends a prompt.

```bash
export PASEO_DICTATION_TRANSCRIPTION_PROMPT="Vocabulary: Paseo, TypeScript."
```

## Live reload and environment overrides

Changes to `features.dictation.*` and `features.voiceMode.*` apply live when you save in **Settings → Host → Voice** or run `paseo reload`, unless a deployment environment variable overrides that path. Changing `providers.local.modelsDir` requires `paseo daemon restart`.

`PASEO_VOICE_LLM_PROVIDER` accepts any valid provider ID configured on the host, including built-in and custom providers. ElevenLabs and OpenRouter keys (`ELEVENLABS_API_KEY`, `OPENROUTER_API_KEY`) are only read from the environment. For the complete list of speech and voice environment variables, see [Environment variables](/docs/reference/configuration#environment-variables).

## Operational notes

Voice mode can launch and control agent sessions. Treat spoken prompts with the same care as typed agent instructions, especially when referencing working directories or destructive operations.

Music and other audio on the phone keep playing, quieter, while voice mode or dictation is on, and return to full volume when it stops. On Android, a podcast app may pause instead, because Android lets apps that play speech choose, and pressing play in a music app while voice mode is on ends voice mode.

On Android, the microphone button in the voice panel picks which mic voice mode and dictation use: the phone's own mic, a connected headset, or Automatic. Paseo remembers the pick on that phone. If the remembered headset is not connected, Android picks automatically until it comes back. iOS and the desktop and web apps have no mic button; they use the system's input.
