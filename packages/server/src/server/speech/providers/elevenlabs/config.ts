import type { PersistedConfig } from "../../../persisted-config.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";

// Flash v2.5 is ElevenLabs' real-time model (about 100 ms to first audio) and speaks Vietnamese.
export const DEFAULT_ELEVENLABS_MODEL = "eleven_flash_v2_5";
// "Sarah", a premade voice every account has. Flash v2.5 picks the language from the text, so
// the same voice reads English and Vietnamese.
export const DEFAULT_ELEVENLABS_VOICE_ID = "EXAVITQu4vr4xnSDxMaL";
export const DEFAULT_ELEVENLABS_BASE_URL = "https://api.elevenlabs.io";

export interface ElevenLabsTtsConfig {
  apiKey: string;
  voiceId: string;
  model: string;
  baseUrl: string;
}

function firstString(...values: (string | undefined)[]): string | undefined {
  return values.map((value) => value?.trim()).find((value) => Boolean(value));
}

/**
 * The key is read from `ELEVENLABS_API_KEY` only. config.json never holds it: the file is
 * readable by every client that edits settings, and the daemon environment is where the host
 * owner already keeps provider keys. Without a key this returns undefined and voice read-back
 * uses the local voice.
 */
export function resolveElevenLabsSpeechConfig(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
  providers: RequestedSpeechProviders;
}): ElevenLabsTtsConfig | undefined {
  const { env, persisted, providers } = params;
  if (providers.voiceTts.provider !== "elevenlabs" || providers.voiceTts.enabled === false) {
    return undefined;
  }
  const apiKey = firstString(env.ELEVENLABS_API_KEY);
  if (!apiKey) return undefined;
  const site = persisted.features?.voiceMode?.tts;
  const configured = site?.provider === "elevenlabs" ? site : undefined;
  return {
    apiKey,
    voiceId: firstString(env.ELEVENLABS_VOICE_ID, configured?.voice) ?? DEFAULT_ELEVENLABS_VOICE_ID,
    model: firstString(configured?.model) ?? DEFAULT_ELEVENLABS_MODEL,
    baseUrl: firstString(env.ELEVENLABS_BASE_URL) ?? DEFAULT_ELEVENLABS_BASE_URL,
  };
}
