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

// Mistral's preset voices that `voxtral-mini-tts-3-1` speaks (`GET /v1/audio/voices`, checked
// 2026-12-24). The first one is the default. Any of them reads any language it is given.
export const MISTRAL_TTS_VOICES = [
  { id: "voice_485", name: "Rob", locale: "en-US" },
  { id: "voice_3150", name: "James", locale: "en-US" },
  { id: "voice_447", name: "Margaret", locale: "en-US" },
  { id: "voice_478", name: "Sheila", locale: "en-US" },
  { id: "voice_1788", name: "David", locale: "en-GB" },
  { id: "voice_591", name: "Fred", locale: "en-GB" },
  { id: "voice_590", name: "Harriet", locale: "en-GB" },
  { id: "voice_3147", name: "Howard", locale: "en-GB" },
  { id: "voice_3149", name: "Hugo", locale: "en-GB" },
  { id: "voice_1787", name: "Mary", locale: "en-GB" },
  { id: "voice_1786", name: "Sky", locale: "en-GB" },
  { id: "voice_3144", name: "Huong", locale: "vi" },
  { id: "voice_479", name: "Maryam", locale: "ar" },
  { id: "voice_3143", name: "Jordi", locale: "ca" },
  { id: "voice_481", name: "Heidi", locale: "de" },
  { id: "voice_3158", name: "Jonas", locale: "de" },
  { id: "voice_483", name: "Elena", locale: "es" },
  { id: "voice_3161", name: "Baptiste", locale: "fr" },
  { id: "voice_3141", name: "Camille", locale: "fr" },
  { id: "voice_3159", name: "Julien", locale: "fr" },
  { id: "voice_589", name: "Lea", locale: "fr" },
  { id: "voice_3137", name: "Manon", locale: "fr" },
  { id: "voice_592", name: "Marie", locale: "fr" },
  { id: "voice_3139", name: "Ananya", locale: "hi" },
  { id: "voice_3153", name: "Himanshu", locale: "hi" },
  { id: "voice_3146", name: "Olivia", locale: "hu" },
  { id: "voice_482", name: "Lorenzo", locale: "it" },
  { id: "voice_3133", name: "Haruto", locale: "ja" },
  { id: "voice_3135", name: "Jin", locale: "ko" },
  { id: "voice_3136", name: "Sung", locale: "ko" },
  { id: "voice_3145", name: "Lotte", locale: "nl" },
  { id: "voice_3160", name: "Willem", locale: "nl" },
  { id: "voice_3157", name: "Wouter", locale: "nl-BE" },
  { id: "voice_3134", name: "Lars", locale: "no" },
  { id: "voice_3154", name: "Leon", locale: "pl" },
  { id: "voice_480", name: "Gabriela", locale: "pt" },
  { id: "voice_3155", name: "Irina", locale: "ro" },
  { id: "voice_3156", name: "Dmitri", locale: "ru" },
  { id: "voice_3132", name: "Tatiana", locale: "ru" },
  { id: "voice_3138", name: "Oran", locale: "tr" },
  { id: "voice_3140", name: "Taras", locale: "uk" },
  { id: "voice_3162", name: "Ka-Yan", locale: "yue" },
  { id: "voice_3142", name: "Mei", locale: "zh" },
] as const;
export const DEFAULT_MISTRAL_TTS_VOICE = "voice_485";

// Per-site settings mirror config.json. Unknown providers remain parseable by older
// clients; the feature UI decides whether it knows how to edit them.
const ModelFields = { model: z.string().optional() };
const OpenAiReadFields = {
  ...ModelFields,
  hasApiKey: z.boolean(),
  baseUrl: z.string().optional(),
  hasCustomBaseUrl: z.boolean().optional(),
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
    .object({
      provider: z.literal("openai"),
      ...OpenAiReadFields,
      voice: z.string().optional(),
    })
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
  // Mistral Voxtral. `hasApiKey` is for MISTRAL_VIBE_API_KEY.
  z
    .object({
      provider: z.literal("mistral"),
      ...ModelFields,
      voice: z.string().optional(),
      hasApiKey: z.boolean(),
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
        // COMPAT(dictationWholeRecording): added after v0.22.4; older daemons omit it.
        wholeRecording: z.boolean().optional(),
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
        // "Clean up my words" for voice mode and dictation. The historical field name
        // `hasApiKey` now means "the daemon found the OMP executable at startup"; OMP owns the
        // Mistral subscription login, so it is not a key check or a login-health check.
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
  z
    .object({
      provider: z.literal("mistral"),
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
        wholeRecording: z.boolean().nullable().optional(),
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
