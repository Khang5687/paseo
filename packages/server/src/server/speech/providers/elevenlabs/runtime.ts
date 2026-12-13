import type { Logger } from "pino";

import type { TextToSpeechProvider } from "../../speech-provider.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import type { ElevenLabsTtsConfig } from "./config.js";
import { CloudWithLocalFallbackTts } from "./fallback-tts.js";
import { ElevenLabsTTS } from "./tts.js";

export function isElevenLabsVoiceRequested(providers: RequestedSpeechProviders): boolean {
  return providers.voiceTts.enabled !== false && providers.voiceTts.provider === "elevenlabs";
}

/**
 * The voice read-back provider when ElevenLabs is selected: ElevenLabs with the local voice
 * behind it. Without a key the local voice speaks alone; without the local voice (its model is
 * not installed yet) ElevenLabs speaks alone and its errors surface as they do for any provider.
 */
export function initializeElevenLabsVoiceTts(params: {
  providers: RequestedSpeechProviders;
  config: ElevenLabsTtsConfig | undefined;
  localVoiceTtsProvider: TextToSpeechProvider | null;
  logger: Logger;
}): TextToSpeechProvider | null {
  const { providers, config, localVoiceTtsProvider, logger } = params;
  if (!isElevenLabsVoiceRequested(providers)) return null;
  if (!config) {
    logger.warn(
      "ElevenLabs voice selected but neither ELEVENLABS_API_KEY nor OPENROUTER_API_KEY is set in the daemon environment; read-back uses the local voice",
    );
    return localVoiceTtsProvider;
  }
  const cloud = new ElevenLabsTTS(config, logger);
  return localVoiceTtsProvider
    ? new CloudWithLocalFallbackTts(cloud, localVoiceTtsProvider, logger)
    : cloud;
}
