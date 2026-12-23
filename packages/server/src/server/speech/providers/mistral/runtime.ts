import type { Logger } from "pino";

import { MISTRAL_API_KEY_ENV } from "../../../session/voice/voice-cleanup.js";
import type { SpeechToTextProvider } from "../../speech-provider.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import { CloudWithLocalFallbackStt } from "../cloud/fallback-stt.js";
import { MistralRealtimeSTT } from "./realtime-stt.js";
import type { MistralSttConfig } from "./stt-config.js";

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
