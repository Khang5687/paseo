import { DEFAULT_MISTRAL_TTS_VOICE } from "@getpaseo/protocol/speech/rpc-schemas";

import type { PersistedConfig } from "../../../persisted-config.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";

/** The env var the daemon reads the Voxtral key from; nothing else holds it. */
export const MISTRAL_API_KEY_ENV = "MISTRAL_VIBE_API_KEY";
export const DEFAULT_MISTRAL_TTS_MODEL = "voxtral-mini-tts-3-1";
export const MISTRAL_API_BASE_URL = "https://api.mistral.ai/v1/";

export interface MistralTtsConfig {
  apiKey: string;
  /** A preset voice (`MISTRAL_TTS_VOICES`) or one saved in the Mistral workspace. */
  voiceId: string;
  model: string;
  baseUrl: string;
}

/** Without the Mistral key this returns undefined and voice read-back uses the local voice. */
export function resolveMistralTtsConfig(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
  providers: RequestedSpeechProviders;
}): MistralTtsConfig | undefined {
  const { env, persisted, providers } = params;
  if (providers.voiceTts.provider !== "mistral" || providers.voiceTts.enabled === false) {
    return undefined;
  }
  const apiKey = env[MISTRAL_API_KEY_ENV]?.trim();
  if (!apiKey) return undefined;
  const site = persisted.features?.voiceMode?.tts;
  const configured = site?.provider === "mistral" ? site : undefined;
  return {
    apiKey,
    voiceId: configured?.voice ?? DEFAULT_MISTRAL_TTS_VOICE,
    model: configured?.model ?? DEFAULT_MISTRAL_TTS_MODEL,
    baseUrl: MISTRAL_API_BASE_URL,
  };
}
