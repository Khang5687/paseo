import { z } from "zod";

import { DICTATION_STT_FOLLOWS_VOICE, type PersistedConfig } from "../persisted-config.js";
import type { PaseoOpenAIConfig, PaseoSpeechConfig } from "../bootstrap.js";
import { resolveLocalSpeechConfig } from "./providers/local/config.js";
import { resolveElevenLabsSpeechConfig } from "./providers/elevenlabs/config.js";
import { resolveElevenLabsSttConfig } from "./providers/elevenlabs/stt-config.js";
import { resolveMistralTtsConfig } from "./providers/mistral/tts-config.js";
import { resolveMistralSttConfig } from "./providers/mistral/stt-config.js";
import { resolveOpenAiSpeechConfig } from "./providers/openai/config.js";
import {
  SpeechProviderIdSchema,
  SttProviderIdSchema,
  VoiceTtsProviderIdSchema,
  type RequestedSpeechProvider,
  type RequestedSpeechProviders,
} from "./speech-types.js";

const OptionalSpeechProviderSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(SpeechProviderIdSchema)
  .optional();

const OptionalSttProviderSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(SttProviderIdSchema)
  .optional();

const OptionalVoiceTtsProviderSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(VoiceTtsProviderIdSchema)
  .optional();

const OptionalBooleanFlagSchema = z
  .union([z.boolean(), z.string().trim().toLowerCase()])
  .optional()
  .transform((value) => {
    if (typeof value === "boolean") {
      return value;
    }
    if (value === undefined) {
      return undefined;
    }
    if (["1", "true", "yes", "y", "on"].includes(value)) {
      return true;
    }
    if (["0", "false", "no", "n", "off"].includes(value)) {
      return false;
    }
    return undefined;
  });

const RequestedSpeechProvidersSchema = z.object({
  dictationStt: OptionalSttProviderSchema.default("local"),
  voiceTurnDetection: OptionalSpeechProviderSchema.default("local"),
  voiceStt: OptionalSttProviderSchema.default("local"),
  voiceTts: OptionalVoiceTtsProviderSchema.default("local"),
});

// Dictation is on unless turned off. Voice mode is opt-in: it downloads its own models and
// runs a hidden agent, so a host only pays for it once someone turns it on.
export const DICTATION_ENABLED_BY_DEFAULT = true;
export const VOICE_MODE_ENABLED_BY_DEFAULT = false;

function resolveOptionalBooleanFlag(value: unknown, fallback: boolean): boolean {
  return OptionalBooleanFlagSchema.parse(value) ?? fallback;
}

interface FeatureProviderInputs {
  configuredValue: string | undefined;
  enabled: boolean;
}

function firstSpeechDefinedValue<T>(values: Array<T | null | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

function buildFeatureProviderInputs(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): Record<keyof RequestedSpeechProviders, FeatureProviderInputs> {
  const voiceModeEnabled = resolveOptionalBooleanFlag(
    firstSpeechDefinedValue<string | boolean>([
      params.env.PASEO_VOICE_MODE_ENABLED,
      params.persisted.features?.voiceMode?.enabled,
    ]),
    VOICE_MODE_ENABLED_BY_DEFAULT,
  );
  return {
    dictationStt: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.PASEO_DICTATION_STT_PROVIDER,
        params.persisted.features?.dictation?.stt?.provider,
      ]),
      enabled: resolveOptionalBooleanFlag(
        firstSpeechDefinedValue<string | boolean>([
          params.env.PASEO_DICTATION_ENABLED,
          params.persisted.features?.dictation?.enabled,
        ]),
        DICTATION_ENABLED_BY_DEFAULT,
      ),
    },
    voiceTurnDetection: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.PASEO_VOICE_TURN_DETECTION_PROVIDER,
        params.persisted.features?.voiceMode?.turnDetection?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
    voiceStt: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.PASEO_VOICE_STT_PROVIDER,
        params.persisted.features?.voiceMode?.stt?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
    voiceTts: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.PASEO_VOICE_TTS_PROVIDER,
        params.persisted.features?.voiceMode?.tts?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
  };
}

interface SpeechInputs {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}

/**
 * Dictation follows voice mode's speech-to-text ("Same as voice mode") unless the env or config
 * names a provider of its own. Unset follows.
 */
export function dictationSttFollowsVoiceMode({ env, persisted }: SpeechInputs): boolean {
  const configured = firstSpeechDefinedValue<string>([
    env.PASEO_DICTATION_STT_PROVIDER,
    persisted.features?.dictation?.stt?.provider,
  ]);
  return (
    configured === undefined || configured.trim().toLowerCase() === DICTATION_STT_FOLLOWS_VOICE
  );
}

/**
 * The inputs dictation's speech-to-text resolves from. When it follows voice mode, voice mode's
 * site and env vars take dictation's place, so every provider resolver (local model, OpenAI,
 * Scribe with its keyterms and local fallback) gives dictation what it gives voice mode. Whether
 * dictation is on stays its own.
 */
export function resolveDictationSttInputs(inputs: SpeechInputs): SpeechInputs {
  if (!dictationSttFollowsVoiceMode(inputs)) return inputs;
  const { env, persisted } = inputs;
  const dictation = { ...persisted.features?.dictation };
  delete dictation.stt;
  const voiceStt = persisted.features?.voiceMode?.stt;
  return {
    env: {
      ...env,
      PASEO_DICTATION_STT_PROVIDER: env.PASEO_VOICE_STT_PROVIDER,
      PASEO_DICTATION_LOCAL_STT_MODEL: env.PASEO_VOICE_LOCAL_STT_MODEL,
      PASEO_DICTATION_LANGUAGE: env.PASEO_VOICE_LANGUAGE ?? env.PASEO_DICTATION_LANGUAGE,
    },
    persisted: {
      ...persisted,
      features: {
        ...persisted.features,
        dictation: { ...dictation, ...(voiceStt ? { stt: voiceStt } : {}) },
      },
    },
  };
}

function buildRequestedFeatureProvider<Id extends string>(
  inputs: FeatureProviderInputs,
  parsedValue: Id,
): RequestedSpeechProvider<Id> {
  return {
    provider: parsedValue,
    explicit: inputs.configuredValue !== undefined,
    enabled: inputs.enabled,
  };
}

export function resolveRequestedSpeechProviders(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): RequestedSpeechProviders {
  const featureProviders = buildFeatureProviderInputs(resolveDictationSttInputs(params));

  const parsed = RequestedSpeechProvidersSchema.parse({
    dictationStt: featureProviders.dictationStt.configuredValue ?? "local",
    voiceTurnDetection: featureProviders.voiceTurnDetection.configuredValue ?? "local",
    voiceStt: featureProviders.voiceStt.configuredValue ?? "local",
    voiceTts: featureProviders.voiceTts.configuredValue ?? "local",
  });

  return {
    dictationStt: buildRequestedFeatureProvider(featureProviders.dictationStt, parsed.dictationStt),
    voiceTurnDetection: buildRequestedFeatureProvider(
      featureProviders.voiceTurnDetection,
      parsed.voiceTurnDetection,
    ),
    voiceStt: buildRequestedFeatureProvider(featureProviders.voiceStt, parsed.voiceStt),
    voiceTts: buildRequestedFeatureProvider(featureProviders.voiceTts, parsed.voiceTts),
  };
}

export function resolveSpeechConfig(params: {
  paseoHome: string;
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): {
  openai: PaseoOpenAIConfig | undefined;
  speech: PaseoSpeechConfig;
} {
  const providers = resolveRequestedSpeechProviders({
    env: params.env,
    persisted: params.persisted,
  });
  const { env, persisted } = resolveDictationSttInputs(params);

  const local = resolveLocalSpeechConfig({
    paseoHome: params.paseoHome,
    env,
    persisted,
    providers,
  });

  const openai = resolveOpenAiSpeechConfig({ env, persisted, providers });

  const elevenlabs = resolveElevenLabsSpeechConfig({ env, persisted, providers });

  const elevenlabsStt = resolveElevenLabsSttConfig({ env, persisted, providers });

  const mistralStt = resolveMistralSttConfig({ env, persisted, providers });

  const mistralTts = resolveMistralTtsConfig({ env, persisted, providers });

  return {
    openai,
    speech: {
      providers,
      localModelsDir: local.modelsDir,
      sttLanguages: local.sttLanguages,
      ...(local.local ? { local: local.local } : {}),
      ...(elevenlabs ? { elevenlabs } : {}),
      ...(elevenlabsStt ? { elevenlabsStt } : {}),
      ...(mistralStt ? { mistralStt } : {}),
      ...(mistralTts ? { mistralTts } : {}),
    },
  };
}
