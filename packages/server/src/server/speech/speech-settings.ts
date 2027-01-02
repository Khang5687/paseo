import {
  classifyOpenAiBaseUrl,
  hasOpenAiBaseUrlOriginChanged,
} from "@getpaseo/protocol/speech/openai-endpoint";
import type { SpeechSettings, SpeechSettingsPatch } from "@getpaseo/protocol/speech/rpc-schemas";

import {
  firstString,
  selectElevenLabsRoute,
  type ElevenLabsRoute,
} from "./providers/elevenlabs/config.js";

import {
  DICTATION_STT_FOLLOWS_VOICE,
  DictationSttConfigSchema,
  MAX_SPEECH_SPEED,
  MIN_SPEECH_SPEED,
  PersistedConfigSchema,
  SpeechSttConfigSchema,
  SpeechTtsConfigSchema,
  type PersistedConfig,
} from "../persisted-config.js";
import {
  dictationSttFollowsVoiceMode,
  resolveRequestedSpeechProviders,
  resolveSpeechConfig,
} from "./speech-config-resolver.js";
import type { SpeechService } from "./speech-runtime.js";
import { LocalSttModelIdSchema, LocalTtsModelIdSchema } from "./providers/local/models.js";
import { MISTRAL_API_KEY_ENV } from "./providers/mistral/tts-config.js";
import { resolveOpenAiEndpoint } from "./providers/openai/config.js";
import { DEFAULT_SIDE_HELPER_MODEL } from "../session/voice/voice-side-helper.js";
import { DEFAULT_REPLY_WINDOW_SECONDS } from "../session/voice/mic-flow.js";
import {
  DEFAULT_VOICE_CLEANUP_MODEL,
  DEFAULT_VOICE_CLEANUP_TIMEOUT_MS,
  VOICE_CLEANUP_PROVIDER,
} from "../session/voice/voice-cleanup.js";

// Smart end-of-talk starts off until its measurements justify on (see docs/voice-send.md).
const DEFAULT_SMART_END = false;
// Picked from the measurement in docs/realtime-voice.md ("Hey Jarvis"): 0.25 wakes no more often
// for real and fires more on sound-alikes; 0.5 misses more in noise.
const DEFAULT_WAKE_WORD_THRESHOLD = 0.3;

type PersistedVoiceMode = NonNullable<NonNullable<PersistedConfig["features"]>["voiceMode"]>;

/**
 * "Clean up my words", stored or its default; on unless turned off. The wire field `hasApiKey`
 * predates the OMP route: it now reports whether the daemon found the OMP executable. OMP owns
 * the Mistral subscription login, so no key or login state is readable here.
 */
function readVoiceCleanup(voiceMode: PersistedVoiceMode | undefined, cleanupAvailable: boolean) {
  const cleanup = voiceMode?.cleanup;
  return {
    enabled: cleanup?.enabled ?? true,
    provider: cleanup?.provider ?? VOICE_CLEANUP_PROVIDER,
    model: cleanup?.model ?? DEFAULT_VOICE_CLEANUP_MODEL,
    timeoutMs: cleanup?.timeoutMs ?? DEFAULT_VOICE_CLEANUP_TIMEOUT_MS,
    hasApiKey: cleanupAvailable,
  };
}

/** The voice mode sound and record switches, stored or their default. */
function readVoiceModeSounds(voiceMode: PersistedVoiceMode | undefined) {
  return {
    sendBeep: voiceMode?.sendBeep ?? true,
    noTextWarning: voiceMode?.noTextWarning ?? true,
    thinkingSound: voiceMode?.thinkingSound ?? false,
    traceAudio: voiceMode?.traceAudio ?? true,
  } as const;
}

/** The voice mode switches that are a stored value or their default. */
function readVoiceModeChoices(voiceMode: PersistedVoiceMode | undefined) {
  return {
    sendMode: voiceMode?.sendMode ?? "auto",
    listenMode: voiceMode?.listenMode ?? "always",
    replyWindowSeconds: voiceMode?.replyWindowSeconds ?? DEFAULT_REPLY_WINDOW_SECONDS,
    smartEnd: voiceMode?.smartEnd ?? DEFAULT_SMART_END,
    wakeWord: voiceMode?.wakeWord ?? true,
    wakeWordThreshold: voiceMode?.wakeWordThreshold ?? DEFAULT_WAKE_WORD_THRESHOLD,
    ...readVoiceModeSounds(voiceMode),
  } as const;
}

interface SpeechRead {
  features: SpeechSettings;
  envOverrides: Record<string, string>;
}

// Owns the per-site wire boundary: credential redaction, env provenance and patch
// semantics. The store never assembles or merges provider objects itself.
export interface SpeechSettingsOwner {
  read(persisted: PersistedConfig): SpeechRead;
  merge(persisted: PersistedConfig, patch: SpeechSettingsPatch): PersistedConfig;
  apply(persisted: PersistedConfig): void;
}

export function createSpeechSettingsOwner(params: {
  paseoHome: string;
  env: NodeJS.ProcessEnv;
  speechService: Pick<SpeechService, "reconfigure">;
  /** Production passes whether OMP was found at daemon startup; standalone reads stay permissive. */
  cleanupAvailable?: boolean;
}): SpeechSettingsOwner {
  const { paseoHome, env, speechService, cleanupAvailable } = params;
  return {
    read: (persisted) => readSpeechSettings(persisted, env, { cleanupAvailable }),
    merge: (persisted, patch) => mergeSpeechSettingsPatch(persisted, patch, env),
    apply: (persisted) => {
      const resolved = resolveSpeechConfig({ paseoHome, env, persisted });
      speechService.reconfigure({ openaiConfig: resolved.openai, speechConfig: resolved.speech });
    },
  };
}

export const DEFAULT_SPEECH_SPEED = 1.2;

// ElevenLabs keeps its keys in the daemon environment, so only which one it found is reported.
// Scribe takes only ELEVENLABS_API_KEY (OpenRouter has no realtime speech-to-text), so a
// speech-to-text site reports no route.
function elevenLabsSiteStatus(
  kind: "stt" | "tts",
  env: NodeJS.ProcessEnv,
): { hasApiKey: boolean; route?: ElevenLabsRoute } {
  if (kind === "stt") return { hasApiKey: Boolean(firstString(env.ELEVENLABS_API_KEY)) };
  const route = selectElevenLabsRoute(env);
  return route ? { hasApiKey: true, route } : { hasApiKey: false };
}

/** What the app may know about a cloud provider's key: that there is one, never the key. */
function cloudSiteStatus(
  provider: string,
  kind: "stt" | "tts",
  savedApiKey: unknown,
  env: NodeJS.ProcessEnv,
): { hasApiKey?: boolean; route?: ElevenLabsRoute } {
  if (provider === "openai") {
    return { hasApiKey: typeof savedApiKey === "string" && savedApiKey.trim().length > 0 };
  }
  if (provider === "elevenlabs") return elevenLabsSiteStatus(kind, env);
  if (provider === "mistral") {
    return { hasApiKey: Boolean(firstString(env[MISTRAL_API_KEY_ENV])) };
  }
  return {};
}

/**
 * How fast read-back is spoken. The chosen setting wins; before one is chosen, a local voice
 * speed set in config or `PASEO_VOICE_LOCAL_TTS_SPEED` still applies (it predates the setting);
 * otherwise the default.
 */
export function resolveSpeechSpeed(persisted: PersistedConfig, env: NodeJS.ProcessEnv): number {
  const tts = persisted.features?.voiceMode?.tts;
  const legacy = Number(
    env.PASEO_VOICE_LOCAL_TTS_SPEED?.trim() || (tts?.provider === "local" ? tts.speed : NaN),
  );
  const speed = persisted.features?.voiceMode?.speechSpeed ?? legacy;
  if (!Number.isFinite(speed)) return DEFAULT_SPEECH_SPEED;
  return Math.min(MAX_SPEECH_SPEED, Math.max(MIN_SPEECH_SPEED, speed));
}

export function readSpeechSettings(
  persisted: PersistedConfig,
  env: NodeJS.ProcessEnv,
  options: { cleanupAvailable?: boolean } = {},
): SpeechRead {
  const dictation = persisted.features?.dictation;
  const voiceMode = persisted.features?.voiceMode;
  const providers = resolveRequestedSpeechProviders({ persisted, env });
  // Following voice mode, dictation reports voice mode's speech-to-text as its own, so an app
  // that predates "Same as voice mode" still shows the engine in use.
  const dictationFollows = dictationSttFollowsVoiceMode({ persisted, env });
  const envOverrides: Record<string, string> = {};
  const recordOverride = (path: string, names: string[], fallback?: unknown) => {
    if (fallback !== undefined) return;
    const name = names.find((candidate) => env[candidate]?.trim());
    if (name) envOverrides[path] = name;
  };
  recordOverride("features.dictation.enabled", ["PASEO_DICTATION_ENABLED"]);
  recordOverride("features.voiceMode.enabled", ["PASEO_VOICE_MODE_ENABLED"]);
  recordOverride("features.voiceMode.turnDetection.provider", [
    "PASEO_VOICE_TURN_DETECTION_PROVIDER",
  ]);

  /** Records where the OpenAI key and address come from; tells whether the address is a custom one. */
  function readOpenAiEndpoint(
    configured: Record<string, unknown> | undefined,
    path: string,
    kind: "stt" | "tts",
  ): boolean {
    const endpoint = resolveOpenAiEndpoint(
      kind,
      {
        apiKey: typeof configured?.apiKey === "string" ? configured.apiKey : undefined,
        baseUrl: typeof configured?.baseUrl === "string" ? configured.baseUrl : undefined,
      },
      env,
    );
    if (endpoint.apiKeyEnv) {
      envOverrides[`${path}.apiKey`] = endpoint.apiKeyEnv;
    }
    if (endpoint.baseUrlEnv) {
      envOverrides[`${path}.baseUrl`] = endpoint.baseUrlEnv;
    }
    return classifyOpenAiBaseUrl(endpoint.baseUrl) === "custom_compatible";
  }

  function readSite(
    site: Record<string, unknown> | undefined,
    provider: string,
    path: string,
    kind: "stt" | "tts",
    providerEnv: string,
    localModelEnv: string,
  ) {
    recordOverride(`${path}.provider`, [providerEnv]);
    const configured = site?.provider === provider ? site : undefined;
    const { apiKey, ...fields } = configured ?? {};
    const openaiModelEnv = kind === "stt" ? "STT_MODEL" : "TTS_MODEL";
    if (provider === "openai" || provider === "local") {
      recordOverride(`${path}.model`, [provider === "openai" ? openaiModelEnv : localModelEnv]);
    }
    if (kind === "stt") {
      const languageVars =
        path === "features.dictation.stt" && !dictationFollows
          ? ["PASEO_DICTATION_LANGUAGE"]
          : ["PASEO_VOICE_LANGUAGE", "PASEO_DICTATION_LANGUAGE"];
      recordOverride(`${path}.language`, languageVars);
    }
    let hasCustomBaseUrl: boolean | undefined;
    if (provider === "openai") {
      hasCustomBaseUrl = readOpenAiEndpoint(configured, path, kind);
      if (kind === "stt") {
        recordOverride(`${path}.confidenceThreshold`, ["STT_CONFIDENCE_THRESHOLD"]);
      } else {
        recordOverride(`${path}.voice`, ["TTS_VOICE"]);
      }
    } else if (provider === "elevenlabs") {
      if (kind === "tts") recordOverride(`${path}.voice`, ["ELEVENLABS_VOICE_ID"]);
    } else if (provider === "local" && kind === "tts") {
      recordOverride(`${path}.speakerId`, ["PASEO_VOICE_LOCAL_TTS_SPEAKER_ID"]);
      recordOverride(`${path}.speed`, ["PASEO_VOICE_LOCAL_TTS_SPEED"]);
      recordOverride(`${path}.numThreads`, ["PASEO_VOICE_LOCAL_TTS_THREADS"]);
    }
    return {
      ...fields,
      provider,
      ...cloudSiteStatus(provider, kind, apiKey, env),
      ...(hasCustomBaseUrl !== undefined ? { hasCustomBaseUrl } : {}),
    };
  }

  return {
    features: {
      dictation: {
        enabled: providers.dictationStt.enabled !== false,
        stt: readSite(
          dictationFollows ? voiceMode?.stt : dictation?.stt,
          providers.dictationStt.provider,
          "features.dictation.stt",
          "stt",
          "PASEO_DICTATION_STT_PROVIDER",
          dictationFollows ? "PASEO_VOICE_LOCAL_STT_MODEL" : "PASEO_DICTATION_LOCAL_STT_MODEL",
        ),
        sttFollowsVoiceMode: dictationFollows,
        wholeRecording: dictation?.wholeRecording !== false,
      },
      voiceMode: {
        enabled: providers.voiceStt.enabled !== false,
        ...readVoiceModeChoices(voiceMode),
        speechSpeed: resolveSpeechSpeed(persisted, env),
        sideHelperModel: voiceMode?.sideHelperModel ?? DEFAULT_SIDE_HELPER_MODEL,
        cleanup: readVoiceCleanup(voiceMode, options.cleanupAvailable ?? true),
        ...(voiceMode?.llm ? { llm: voiceMode.llm } : {}),
        ...(voiceMode?.turnDetection
          ? {
              turnDetection: {
                ...voiceMode.turnDetection,
                provider: providers.voiceTurnDetection.provider,
              },
            }
          : {}),
        stt: readSite(
          voiceMode?.stt,
          providers.voiceStt.provider,
          "features.voiceMode.stt",
          "stt",
          "PASEO_VOICE_STT_PROVIDER",
          "PASEO_VOICE_LOCAL_STT_MODEL",
        ),
        tts: readSite(
          voiceMode?.tts,
          providers.voiceTts.provider,
          "features.voiceMode.tts",
          "tts",
          "PASEO_VOICE_TTS_PROVIDER",
          "PASEO_VOICE_LOCAL_TTS_MODEL",
        ),
      },
    },
    envOverrides,
  };
}

function mergeFields(current: Record<string, unknown> | undefined, patch: Record<string, unknown>) {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null || (typeof value === "string" && !value.trim())) delete next[key];
    else next[key] = typeof value === "string" ? value.trim() : value;
  }
  return next;
}

const SITE_SCHEMAS = {
  dictationStt: DictationSttConfigSchema,
  stt: SpeechSttConfigSchema,
  tts: SpeechTtsConfigSchema,
} as const;

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function clearApiKeyOnHostChange(
  current: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
  patch: Record<string, unknown>,
  kind: "stt" | "tts",
  env: NodeJS.ProcessEnv,
): void {
  if (
    next.provider !== "openai" ||
    patch.baseUrl === undefined ||
    patch.apiKey !== undefined ||
    !optionalText(current?.apiKey)?.trim()
  ) {
    return;
  }
  const beforeEndpoint = resolveOpenAiEndpoint(
    kind,
    { apiKey: optionalText(current?.apiKey), baseUrl: optionalText(current?.baseUrl) },
    env,
  );
  const afterEndpoint = resolveOpenAiEndpoint(
    kind,
    { apiKey: optionalText(next.apiKey), baseUrl: optionalText(next.baseUrl) },
    env,
  );
  if (hasOpenAiBaseUrlOriginChanged(beforeEndpoint.baseUrl, afterEndpoint.baseUrl)) {
    delete next.apiKey;
  }
}

function mergeSite(
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
  site: keyof typeof SITE_SCHEMAS,
  env: NodeJS.ProcessEnv,
) {
  const kind = site === "tts" ? "tts" : "stt";
  // Unset dictation follows voice mode; every other unset site is local.
  const defaultProvider = site === "dictationStt" ? DICTATION_STT_FOLLOWS_VOICE : "local";
  const providerChanged =
    patch.provider !== undefined && patch.provider !== (current?.provider ?? defaultProvider);
  const next = mergeFields(providerChanged ? undefined : current, patch);
  next.provider ??= defaultProvider;
  if (!providerChanged) {
    clearApiKeyOnHostChange(current, next, patch, kind, env);
  }
  const parsed = SITE_SCHEMAS[site].parse(next);
  if (parsed.provider === "local" && parsed.model !== undefined) {
    const schema = kind === "stt" ? LocalSttModelIdSchema : LocalTtsModelIdSchema;
    if (!schema.safeParse(parsed.model).success) {
      throw new Error(
        `Unknown local ${kind === "stt" ? "speech-to-text" : "voice"} model: ${parsed.model}`,
      );
    }
  }
  return parsed;
}

export function mergeSpeechSettingsPatch(
  persisted: PersistedConfig,
  patch: SpeechSettingsPatch,
  env: NodeJS.ProcessEnv = {},
): PersistedConfig {
  const features = { ...persisted.features };
  if (patch.dictation) {
    const { stt, ...rest } = patch.dictation;
    const next = mergeFields(features.dictation, rest);
    if (stt) next.stt = mergeSite(features.dictation?.stt, stt, "dictationStt", env);
    features.dictation = PersistedConfigSchema.shape.features.unwrap().shape.dictation.parse(next);
  }
  if (patch.voiceMode) {
    const { stt, tts, llm, turnDetection, cleanup, ...rest } = patch.voiceMode;
    const next = mergeFields(features.voiceMode, rest);
    if (cleanup) next.cleanup = mergeFields(features.voiceMode?.cleanup, cleanup);
    if (stt) next.stt = mergeSite(features.voiceMode?.stt, stt, "stt", env);
    if (tts) next.tts = mergeSite(features.voiceMode?.tts, tts, "tts", env);
    if (llm) next.llm = mergeFields(features.voiceMode?.llm, llm);
    if (turnDetection)
      next.turnDetection = mergeFields(features.voiceMode?.turnDetection, turnDetection);
    features.voiceMode = PersistedConfigSchema.shape.features.unwrap().shape.voiceMode.parse(next);
  }
  return { ...persisted, features };
}
