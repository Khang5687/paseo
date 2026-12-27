import type { Logger } from "pino";

import type { SpeechToTextProvider, TextToSpeechProvider } from "../../speech-provider.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import { CloudWithLocalFallbackStt } from "../cloud/fallback-stt.js";
import type { ElevenLabsTtsConfig } from "./config.js";
import { CloudWithLocalFallbackTts } from "../cloud/fallback-tts.js";
import { ElevenLabsRealtimeSTT } from "./realtime-stt.js";
import type { ElevenLabsSttConfig } from "./stt-config.js";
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
    ? new CloudWithLocalFallbackTts(
        cloud,
        localVoiceTtsProvider,
        logger.child({ provider: "elevenlabs" }),
      )
    : cloud;
}

/**
 * One speech-to-text site's provider when ElevenLabs Scribe is selected for it: Scribe with the
 * local model behind it. Without ELEVENLABS_API_KEY the local model hears alone; without the
 * local model (not installed yet) Scribe hears alone and its errors surface as for any provider.
 */
export function initializeElevenLabsStt(params: {
  requested: RequestedSpeechProviders["voiceStt"];
  site: "voice" | "dictation";
  config: ElevenLabsSttConfig | undefined;
  localSttProvider: SpeechToTextProvider | null;
  logger: Logger;
}): SpeechToTextProvider | null {
  const { requested, site, config, localSttProvider, logger } = params;
  if (requested.enabled === false || requested.provider !== "elevenlabs") return null;
  if (!config) {
    logger.warn(
      { site },
      "ElevenLabs speech-to-text selected but ELEVENLABS_API_KEY is not set in the daemon environment; the local model hears",
    );
    return localSttProvider;
  }
  const cloud = new ElevenLabsRealtimeSTT(config, logger);
  return localSttProvider ? new CloudWithLocalFallbackStt(cloud, localSttProvider, logger) : cloud;
}
