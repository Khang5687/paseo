import type { PersistedConfig } from "../../../persisted-config.js";
import { MISTRAL_API_KEY_ENV } from "../../../session/voice/voice-cleanup.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import { buildSttKeyterms } from "../cloud/keyterms.js";

export const DEFAULT_MISTRAL_STT_MODEL = "voxtral-mini-transcribe-realtime-3-1";
export const MISTRAL_REALTIME_BASE_URL = "wss://api.mistral.ai";
/**
 * Candidate languages sent without a site `language`. With free detection Voxtral wrote a
 * Vietnamese sentence with English words in it as English nonsense; with this list it wrote
 * Vietnamese, and English came out the same either way (synthetic clips, 2026-12-23).
 */
export const DEFAULT_MISTRAL_STT_LANGUAGES: readonly string[] = ["en", "vi"];

export interface MistralSttConfig {
  apiKey: string;
  /** `wss://` origin of the realtime API. */
  baseUrl: string;
  model: string;
  keyterms: string[];
  /** Only when the site sets one: without it Voxtral picks from `DEFAULT_MISTRAL_STT_LANGUAGES`. */
  language?: string;
}

export interface MistralSttSiteConfigs {
  voice?: MistralSttConfig;
  dictation?: MistralSttConfig;
}

/**
 * Voxtral takes the key the word cleanup uses. Without it a site set to Mistral gets no config,
 * and the local model hears alone.
 */
export function resolveMistralSttConfig(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
  providers: RequestedSpeechProviders;
}): MistralSttSiteConfigs | undefined {
  const { env, persisted, providers } = params;
  const apiKey = env[MISTRAL_API_KEY_ENV]?.trim();
  if (!apiKey) return undefined;
  const siteConfig = (
    requested: RequestedSpeechProviders["voiceStt"],
    site: NonNullable<NonNullable<PersistedConfig["features"]>["dictation"]>["stt"],
  ): MistralSttConfig | undefined => {
    if (requested.provider !== "mistral" || requested.enabled === false) return undefined;
    const configured = site?.provider === "mistral" ? site : undefined;
    const language = configured?.language?.trim();
    return {
      apiKey,
      baseUrl: MISTRAL_REALTIME_BASE_URL,
      model: configured?.model ?? DEFAULT_MISTRAL_STT_MODEL,
      keyterms: buildSttKeyterms(configured?.keyterms),
      ...(language ? { language } : {}),
    };
  };
  const voice = siteConfig(providers.voiceStt, persisted.features?.voiceMode?.stt);
  const dictation = siteConfig(providers.dictationStt, persisted.features?.dictation?.stt);
  if (!voice && !dictation) return undefined;
  return { ...(voice ? { voice } : {}), ...(dictation ? { dictation } : {}) };
}
