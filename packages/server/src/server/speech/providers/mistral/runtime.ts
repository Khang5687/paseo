import type { Logger } from "pino";

import { MISTRAL_API_KEY_ENV } from "../../../session/voice/voice-cleanup.js";
import type { SpeechToTextProvider, TextToSpeechProvider } from "../../speech-provider.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import { CloudWithLocalFallbackStt } from "../cloud/fallback-stt.js";
import { CloudWithLocalFallbackTts } from "../cloud/fallback-tts.js";
import { MistralRealtimeSTT } from "./realtime-stt.js";
import type { MistralSttConfig } from "./stt-config.js";
import type { MistralTtsConfig } from "./tts-config.js";
import { MistralTTS } from "./tts.js";

/**
 * The voice read-back provider when Voxtral is selected: Voxtral with the local voice behind it.
 * Without the key the local voice speaks alone; without the local voice (its model is not
 * installed yet) Voxtral speaks alone and its errors surface as they do for any provider.
 */
export function initializeMistralVoiceTts(params: {
  providers: RequestedSpeechProviders;
  config: MistralTtsConfig | undefined;
  localVoiceTtsProvider: TextToSpeechProvider | null;
  logger: Logger;
}): TextToSpeechProvider | null {
  const { providers, config, localVoiceTtsProvider, logger } = params;
  const { voiceTts } = providers;
  if (voiceTts.enabled === false || voiceTts.provider !== "mistral") return null;
  if (!config) {
    logger.warn(
      `Mistral voice selected but ${MISTRAL_API_KEY_ENV} is not set in the daemon environment; read-back uses the local voice`,
    );
    return localVoiceTtsProvider;
  }
  const cloud = new MistralTTS(config, logger);
  return localVoiceTtsProvider
    ? new CloudWithLocalFallbackTts(
        cloud,
        localVoiceTtsProvider,
        logger.child({ provider: "mistral" }),
      )
    : cloud;
}

/**
 * One speech-to-text site's provider when Mistral is selected for it: Voxtral with the local model
 * behind it. Without the key the local model hears alone; without the local model (not installed
 * yet) Voxtral hears alone and its errors surface as for any provider.
 */
export function initializeMistralStt(params: {
  requested: RequestedSpeechProviders["voiceStt"];
  site: "voice" | "dictation";
  config: MistralSttConfig | undefined;
  localSttProvider: SpeechToTextProvider | null;
  logger: Logger;
}): SpeechToTextProvider | null {
  const { requested, site, config, localSttProvider, logger } = params;
  if (requested.enabled === false || requested.provider !== "mistral") return null;
  if (!config) {
    logger.warn(
      { site },
      `Mistral speech-to-text selected but ${MISTRAL_API_KEY_ENV} is not set in the daemon environment; the local model hears`,
    );
    return localSttProvider;
  }
  const cloud = new MistralRealtimeSTT(config, logger);
  return localSttProvider ? new CloudWithLocalFallbackStt(cloud, localSttProvider, logger) : cloud;
}
