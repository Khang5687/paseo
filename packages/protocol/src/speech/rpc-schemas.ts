import { z } from "zod";

// The voices OpenRouter's ElevenLabs Flash v2.5 accepts (`GET /api/v1/audio/speech/models`,
// checked 2026-11-29). The direct ElevenLabs route takes a voice id instead.
export const OPENROUTER_ELEVENLABS_VOICES = [
  "george",
  "sarah",
  "adam",
  "alice",
  "bella",
  "bill",
  "brian",
  "callum",
  "charlie",
  "chris",
  "daniel",
  "eric",
  "harry",
  "jessica",
  "laura",
  "liam",
  "lily",
  "matilda",
  "river",
  "roger",
  "will",
] as const;
export const DEFAULT_OPENROUTER_ELEVENLABS_VOICE = "sarah";

// Per-site settings mirror config.json. Unknown providers remain parseable by older
// clients; the feature UI decides whether it knows how to edit them.
const ModelFields = { model: z.string().optional() };
const OpenAiReadFields = {
  ...ModelFields,
  hasApiKey: z.boolean(),
  baseUrl: z.string().optional(),
};
const SttReadFields = {
  language: z.string().optional(),
  confidenceThreshold: z.number().optional(),
};
const LocalTtsFields = { speakerId: z.number().int().optional(), speed: z.number().optional() };

export const SpeechSttSettingsSchema = z.union([
  z
    .object({ provider: z.literal("local"), ...ModelFields, language: z.string().optional() })
    .passthrough(),
  z.object({ provider: z.literal("openai"), ...OpenAiReadFields, ...SttReadFields }).passthrough(),
  // ElevenLabs Scribe, with the local model behind it. The key lives in the daemon environment
  // (ELEVENLABS_API_KEY only); `hasApiKey` says whether the daemon found it.
  z
    .object({
      provider: z.literal("elevenlabs"),
      ...ModelFields,
      language: z.string().optional(),
      keyterms: z.array(z.string()).optional(),
      hasApiKey: z.boolean(),
    })
    .passthrough(),
  // Mistral Voxtral, with the local model behind it. `hasApiKey` is for MISTRAL_VIBE_API_KEY.
  z
    .object({
      provider: z.literal("mistral"),
      ...ModelFields,
      language: z.string().optional(),
      keyterms: z.array(z.string()).optional(),
      hasApiKey: z.boolean(),
    })
    .passthrough(),
  z.object({ provider: z.string(), ...ModelFields }).passthrough(),
]);
export const SpeechTtsSettingsSchema = z.union([
  z.object({ provider: z.literal("local"), ...ModelFields, ...LocalTtsFields }).passthrough(),
  z
    .object({ provider: z.literal("openai"), ...OpenAiReadFields, voice: z.string().optional() })
    .passthrough(),
  // The key lives in the daemon environment; `hasApiKey` says whether the daemon found it.
  // `route` says which key it found: "direct" (ELEVENLABS_API_KEY) or "openrouter"
  // (OPENROUTER_API_KEY). Absent without a key, and from a host that predates the OpenRouter route.
  z
    .object({
      provider: z.literal("elevenlabs"),
      ...ModelFields,
      voice: z.string().optional(),
      hasApiKey: z.boolean(),
      route: z.string().optional(),
    })
    .passthrough(),
  z.object({ provider: z.string(), ...ModelFields }).passthrough(),
]);

export const SpeechSettingsSchema = z
  .object({
    dictation: z
      .object({
        enabled: z.boolean(),
        stt: SpeechSttSettingsSchema,
        // COMPAT(dictationSttFollowsVoice): added after v0.18.1; older daemons omit it.
        // `true`: dictation uses voice mode's speech-to-text ("Same as voice mode"), and `stt`
        // reports voice mode's site. Choose it by saving `stt.provider: "voice"`.
        sttFollowsVoiceMode: z.boolean().optional(),
      })
      .passthrough(),
    voiceMode: z
      .object({
        enabled: z.boolean(),
        stt: SpeechSttSettingsSchema,
        tts: SpeechTtsSettingsSchema,
        llm: z
          .object({ provider: z.string().optional(), model: z.string().optional() })
          .passthrough()
          .optional(),
        turnDetection: z.object({ provider: z.string().optional() }).passthrough().optional(),
        // COMPAT(voiceSendMode): added after v0.18.1; older daemons omit it. "auto" or "over".
        sendMode: z.string().optional(),
        // COMPAT(voiceMicFlow): added after v0.18.1; older daemons omit it. "always" or "wake":
        // "wake" sleeps the mic while the agent works. Seconds the mic stays open after a reply.
        listenMode: z.string().optional(),
        replyWindowSeconds: z.number().optional(),
        // COMPAT(voiceSpeechSpeed): added after v0.18.1; older daemons omit it.
        // Read-back speed, 1 = normal.
        speechSpeed: z.number().optional(),
        // COMPAT(voiceSendBeep): added after v0.18.1; older daemons omit it.
        // `false` silences the send beep.
        sendBeep: z.boolean().optional(),
        // COMPAT(voiceAlerts): added after v0.18.1; older daemons omit it.
        // `false` turns off the "I'm not getting your words" warning.
        noTextWarning: z.boolean().optional(),
        // COMPAT(voiceThinkingSound): added after v0.18.1; older daemons omit it.
        // `true` lets the app play its repeating waiting tone; off by default.
        thinkingSound: z.boolean().optional(),
        // COMPAT(voiceSmartEnd): added after v0.18.1; older daemons omit it.
        // `true` ends a turn when the speaker sounds finished, not after a fixed silence.
        smartEnd: z.boolean().optional(),
        // COMPAT(voiceSideHelper): added after v0.18.1; older daemons omit it.
        // "<provider>/<model>" that answers "Paseo, ..." questions.
        sideHelperModel: z.string().optional(),
        // COMPAT(voiceWakeWord): added after v0.18.1; older daemons omit both.
        // `false` turns "Hey Jarvis" off for this host's voice. `wakeWordThreshold` is the
        // detector score (0-1) that wakes it; no settings row sets it.
        wakeWord: z.boolean().optional(),
        wakeWordThreshold: z.number().optional(),
        // COMPAT(voiceTraceAudio): added after v0.18.1; older daemons omit it.
        // `false` stops saving each voice turn's audio next to the voice trace.
        traceAudio: z.boolean().optional(),
        // COMPAT(voiceCleanup): added after v0.21.5; older daemons omit it.
        // "Clean up my words" for voice mode and dictation. The key lives in the daemon
        // environment; `hasApiKey` says whether the daemon found it.
        cleanup: z
          .object({
            enabled: z.boolean(),
            provider: z.string(),
            model: z.string(),
            timeoutMs: z.number(),
            hasApiKey: z.boolean(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

const ModelPatchFields = { model: z.string().nullable().optional() };
const OpenAiPatchFields = {
  ...ModelPatchFields,
  apiKey: z.string().nullable().optional(),
  baseUrl: z.string().nullable().optional(),
};
const SttPatchFields = {
  language: z.string().nullable().optional(),
  confidenceThreshold: z.number().nullable().optional(),
};
const LocalTtsPatchFields = {
  speakerId: z.number().int().nullable().optional(),
  speed: z.number().nullable().optional(),
};
const SpeechSttSettingsPatchSchema = z.union([
  z
    .object({
      provider: z.literal("local"),
      ...ModelPatchFields,
      language: z.string().nullable().optional(),
    })
    .passthrough(),
  z
    .object({ provider: z.literal("openai"), ...OpenAiPatchFields, ...SttPatchFields })
    .passthrough(),
  z.object({ provider: z.string().nullable() }).passthrough(),
  z
    .object({ provider: z.undefined().optional(), ...OpenAiPatchFields, ...SttPatchFields })
    .passthrough(),
]);
const SpeechTtsSettingsPatchSchema = z.union([
  z
    .object({ provider: z.literal("local"), ...ModelPatchFields, ...LocalTtsPatchFields })
    .passthrough(),
  z
    .object({
      provider: z.literal("openai"),
      ...OpenAiPatchFields,
      voice: z.string().nullable().optional(),
    })
    .passthrough(),
  z
    .object({
      provider: z.literal("elevenlabs"),
      ...ModelPatchFields,
      voice: z.string().nullable().optional(),
    })
    .passthrough(),
  z.object({ provider: z.string().nullable() }).passthrough(),
  z
    .object({
      provider: z.undefined().optional(),
      ...OpenAiPatchFields,
      ...LocalTtsPatchFields,
      voice: z.string().nullable().optional(),
    })
    .passthrough(),
]);
export const SpeechSettingsPatchSchema = z
  .object({
    dictation: z
      .object({
        enabled: z.boolean().nullable().optional(),
        stt: SpeechSttSettingsPatchSchema.optional(),
      })
      .passthrough()
      .optional(),
    voiceMode: z
      .object({
        enabled: z.boolean().nullable().optional(),
        stt: SpeechSttSettingsPatchSchema.optional(),
        tts: SpeechTtsSettingsPatchSchema.optional(),
        llm: z
          .object({
            provider: z.string().nullable().optional(),
            model: z.string().nullable().optional(),
          })
          .passthrough()
          .optional(),
        turnDetection: z
          .object({ provider: z.string().nullable().optional() })
          .passthrough()
          .optional(),
        sendMode: z.string().nullable().optional(),
        listenMode: z.string().nullable().optional(),
        replyWindowSeconds: z.number().nullable().optional(),
        speechSpeed: z.number().nullable().optional(),
        sendBeep: z.boolean().nullable().optional(),
        noTextWarning: z.boolean().nullable().optional(),
        thinkingSound: z.boolean().nullable().optional(),
        smartEnd: z.boolean().nullable().optional(),
        sideHelperModel: z.string().nullable().optional(),
        wakeWord: z.boolean().nullable().optional(),
        wakeWordThreshold: z.number().nullable().optional(),
        traceAudio: z.boolean().nullable().optional(),
        cleanup: z
          .object({
            enabled: z.boolean().nullable().optional(),
            model: z.string().nullable().optional(),
            timeoutMs: z.number().nullable().optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type SpeechSettings = z.infer<typeof SpeechSettingsSchema>;
export type SpeechSettingsPatch = z.infer<typeof SpeechSettingsPatchSchema>;

// ---------------------------------------------------------------------------
// Local speech models: catalog, install state, download, delete.
// ---------------------------------------------------------------------------

export const LocalSpeechModelSchema = z
  .object({
    id: z.string(),
    // "stt" or "tts".
    kind: z.string(),
    label: z.string(),
    description: z.string(),
    languages: z.array(z.string()),
    downloadSizeBytes: z.number(),
    isDefault: z.boolean(),
    // Selected by an enabled feature; the daemon keeps it installed.
    inUse: z.boolean(),
    // "installed" | "not_installed" | "downloading" | "extracting" | "failed".
    status: z.string(),
    receivedBytes: z.number().optional(),
    totalBytes: z.number().optional(),
    error: z.string().optional(),
  })
  .passthrough();

export type LocalSpeechModel = z.infer<typeof LocalSpeechModelSchema>;

export const SpeechLocalModelsListRequestSchema = z.object({
  type: z.literal("speech.local_models.list.request"),
  requestId: z.string(),
});

export const SpeechLocalModelsDownloadRequestSchema = z.object({
  type: z.literal("speech.local_models.download.request"),
  requestId: z.string(),
  modelId: z.string(),
});

export const SpeechLocalModelsDeleteRequestSchema = z.object({
  type: z.literal("speech.local_models.delete.request"),
  requestId: z.string(),
  modelId: z.string(),
});

export const SpeechLocalModelsListResponseSchema = z.object({
  type: z.literal("speech.local_models.list.response"),
  payload: z.object({
    requestId: z.string(),
    models: z.array(LocalSpeechModelSchema),
    error: z.string().nullable(),
  }),
});

// Resolves once the download starts; poll the list for progress.
export const SpeechLocalModelsDownloadResponseSchema = z.object({
  type: z.literal("speech.local_models.download.response"),
  payload: z.object({
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

export const SpeechLocalModelsDeleteResponseSchema = z.object({
  type: z.literal("speech.local_models.delete.response"),
  payload: z.object({
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});
