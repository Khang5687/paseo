import { DEFAULT_MISTRAL_TTS_VOICE } from "@getpaseo/protocol/speech/rpc-schemas";

import type { PersistedConfig } from "../../../persisted-config.js";
import { MISTRAL_API_KEY_ENV } from "../../../session/voice/voice-cleanup.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";

// 3.0, not 3.1: with voice_485 a Vietnamese transcriber understood 79 of 80 short Vietnamese
// sentences on 3.0 and 59 of 80 on 3.1 (2026-12-24). See docs/voice-readback.md#voxtral.
export const DEFAULT_MISTRAL_TTS_MODEL = "voxtral-mini-tts-3-0";
export const MISTRAL_API_BASE_URL = "https://api.mistral.ai/v1/";

export interface MistralTtsConfig {
  apiKey: string;
  /** A preset voice (`MISTRAL_TTS_VOICES`) or one saved in the Mistral workspace. */
  voiceId: string;
  model: string;
  baseUrl: string;
}

/**
 * Voxtral takes the key the word cleanup uses. Without it this returns undefined and voice
 * read-back uses the local voice.
 */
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
