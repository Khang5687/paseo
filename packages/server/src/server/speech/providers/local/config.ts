import path from "node:path";

import { z } from "zod";

import type { PersistedConfig } from "../../../persisted-config.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import {
  DEFAULT_LOCAL_STT_MODEL,
  DEFAULT_LOCAL_TTS_MODEL,
  LocalSttModelIdSchema,
  LocalTtsModelIdSchema,
  type LocalSpeechModelId,
  type LocalSttModelId,
  type LocalTtsModelId,
} from "./models.js";

export interface LocalSpeechModelConfig {
  dictationStt: LocalSttModelId;
  voiceStt: LocalSttModelId;
  voiceTts: LocalTtsModelId;
  voiceTtsSpeakerId?: number;
  voiceTtsThreads?: number;
}

export interface LocalSpeechProviderConfig {
  modelsDir: string;
  models: LocalSpeechModelConfig;
}

export interface ResolvedLocalSpeechConfig {
  local: LocalSpeechProviderConfig | undefined;
  modelsDir: string;
  sttLanguages: LocalSpeechSttLanguageConfig;
}

export type { LocalSpeechModelId, LocalSttModelId, LocalTtsModelId };

export const LOCAL_STT_AUTO_COMMIT_SECONDS = 15;
/** A live voice session decodes at most this much audio at once. */
export const LIVE_STT_PIECE_MAX_SECONDS = 20;

const DEFAULT_LOCAL_MODELS_SUBDIR = path.join("models", "local-speech");
const DEFAULT_STT_LANGUAGE = "en";

export interface LocalSpeechSttLanguageConfig {
  dictation: string | undefined;
  voice: string;
}

const NumberLikeSchema = z.union([z.number(), z.string().trim().min(1)]);
const LanguageSchema = z.string().trim().min(1).default(DEFAULT_STT_LANGUAGE);

const OptionalIntegerSchema = NumberLikeSchema.pipe(
  z.coerce.number<string | number>().int(),
).optional();

const LocalSpeechResolutionSchema = z.object({
  includeProviderConfig: z.boolean(),
  modelsDir: z.string().trim().min(1),
  dictationLocalSttModel: LocalSttModelIdSchema.default(DEFAULT_LOCAL_STT_MODEL),
  voiceLocalSttModel: LocalSttModelIdSchema.default(DEFAULT_LOCAL_STT_MODEL),
  voiceLocalTtsModel: LocalTtsModelIdSchema.default(DEFAULT_LOCAL_TTS_MODEL),
  dictationLanguage: z.string().trim().min(1).optional(),
  voiceLanguage: LanguageSchema,
  voiceLocalTtsSpeakerId: OptionalIntegerSchema,
  voiceLocalTtsThreads: NumberLikeSchema.pipe(
    z.coerce.number<string | number>().int().min(1).max(32),
  ).optional(),
});

function persistedLocalFeatureModel(
  provider: RequestedSpeechProviders[keyof RequestedSpeechProviders]["provider"],
  enabled: boolean | undefined,
  site: { provider: string; model?: string } | undefined,
): string | undefined {
  if (provider !== "local" || enabled === false) {
    return undefined;
  }
  return site?.provider === "local" ? site.model : undefined;
}

// The local voice reads read-back aloud when it is selected, and stands behind ElevenLabs when
// that is selected, so both need its model installed.
export function usesLocalVoiceTts(providers: RequestedSpeechProviders): boolean {
  return (
    providers.voiceTts.enabled !== false &&
    ["local", "elevenlabs", "mistral"].includes(providers.voiceTts.provider)
  );
}

// The local model hears when it is selected, and stands behind a cloud speech-to-text (ElevenLabs
// Scribe, Mistral Voxtral) when that is selected, so all of them need its model installed.
export function usesLocalStt(requested: RequestedSpeechProviders["voiceStt"]): boolean {
  return requested.enabled !== false && requested.provider !== "openai";
}

function shouldIncludeLocalProviderConfig(params: {
  providers: RequestedSpeechProviders;
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): boolean {
  const localRequestedByFeature =
    usesLocalStt(params.providers.dictationStt) ||
    usesLocalStt(params.providers.voiceStt) ||
    usesLocalVoiceTts(params.providers) ||
    // Turn detection is always local, so an enabled local turn detector
    // needs the local provider config even when no speech site uses it.
    (params.providers.voiceTurnDetection.enabled !== false &&
      params.providers.voiceTurnDetection.provider === "local");

  return (
    localRequestedByFeature ||
    params.env.PASEO_LOCAL_MODELS_DIR !== undefined ||
    params.persisted.providers?.local?.modelsDir !== undefined
  );
}

function firstDefinedValue<T>(values: Array<T | null | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

function firstNonEmptyString(values: Array<string | null | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return undefined;
}

function buildLocalSpeechLanguageResolutionInput(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): Record<string, unknown> {
  const { env, persisted } = params;
  const dictationStt = persisted.features?.dictation?.stt;
  // A dictation site that follows voice mode carries no language of its own.
  const dictationSiteLanguage =
    dictationStt && "language" in dictationStt ? dictationStt.language : undefined;
  return {
    dictationLanguage: firstNonEmptyString([env.PASEO_DICTATION_LANGUAGE, dictationSiteLanguage]),
    voiceLanguage: firstNonEmptyString([
      env.PASEO_VOICE_LANGUAGE,
      env.PASEO_DICTATION_LANGUAGE,
      persisted.features?.voiceMode?.stt?.language,
      dictationSiteLanguage,
      DEFAULT_STT_LANGUAGE,
    ]),
  };
}

function buildLocalSpeechResolutionInput(params: {
  paseoHome: string;
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
  providers: RequestedSpeechProviders;
  includeProviderConfig: boolean;
}): Record<string, unknown> {
  const { paseoHome, env, persisted, providers, includeProviderConfig } = params;
  const tts = persisted.features?.voiceMode?.tts;
  const localTts = tts?.provider === "local" ? tts : undefined;
  return {
    includeProviderConfig,
    modelsDir: firstDefinedValue<string>([
      env.PASEO_LOCAL_MODELS_DIR,
      persisted.providers?.local?.modelsDir,
      path.join(paseoHome, DEFAULT_LOCAL_MODELS_SUBDIR),
    ]),
    dictationLocalSttModel: firstDefinedValue<string>([
      env.PASEO_DICTATION_LOCAL_STT_MODEL,
      persistedLocalFeatureModel(
        providers.dictationStt.provider,
        providers.dictationStt.enabled,
        persisted.features?.dictation?.stt,
      ),
      DEFAULT_LOCAL_STT_MODEL,
    ]),
    voiceLocalSttModel: firstDefinedValue<string>([
      env.PASEO_VOICE_LOCAL_STT_MODEL,
      persistedLocalFeatureModel(
        providers.voiceStt.provider,
        providers.voiceStt.enabled,
        persisted.features?.voiceMode?.stt,
      ),
      DEFAULT_LOCAL_STT_MODEL,
    ]),
    voiceLocalTtsModel: firstDefinedValue<string>([
      env.PASEO_VOICE_LOCAL_TTS_MODEL,
      persistedLocalFeatureModel(
        providers.voiceTts.provider,
        providers.voiceTts.enabled,
        persisted.features?.voiceMode?.tts,
      ),
      DEFAULT_LOCAL_TTS_MODEL,
    ]),
    ...buildLocalSpeechLanguageResolutionInput({ env, persisted }),
    voiceLocalTtsSpeakerId: firstDefinedValue<string | number>([
      env.PASEO_VOICE_LOCAL_TTS_SPEAKER_ID,
      localTts?.speakerId,
    ]),
    voiceLocalTtsThreads: firstDefinedValue<string | number>([
      env.PASEO_VOICE_LOCAL_TTS_THREADS,
      localTts?.numThreads,
    ]),
  };
}

export function resolveLocalSpeechConfig(params: {
  paseoHome: string;
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
  providers: RequestedSpeechProviders;
}): ResolvedLocalSpeechConfig {
  const includeProviderConfig = shouldIncludeLocalProviderConfig(params);
  const parsed = LocalSpeechResolutionSchema.parse(
    buildLocalSpeechResolutionInput({ ...params, includeProviderConfig }),
  );

  const resolvedVoiceTtsSpeakerId = parsed.voiceLocalTtsSpeakerId ?? 0;

  return {
    modelsDir: parsed.modelsDir,
    sttLanguages: {
      dictation: parsed.dictationLanguage,
      voice: parsed.voiceLanguage,
    },
    local: parsed.includeProviderConfig
      ? {
          modelsDir: parsed.modelsDir,
          models: {
            dictationStt: parsed.dictationLocalSttModel,
            voiceStt: parsed.voiceLocalSttModel,
            voiceTts: parsed.voiceLocalTtsModel,
            ...(resolvedVoiceTtsSpeakerId !== undefined
              ? { voiceTtsSpeakerId: resolvedVoiceTtsSpeakerId }
              : {}),
            ...(parsed.voiceLocalTtsThreads !== undefined
              ? { voiceTtsThreads: parsed.voiceLocalTtsThreads }
              : {}),
          },
        }
      : undefined,
  };
}
