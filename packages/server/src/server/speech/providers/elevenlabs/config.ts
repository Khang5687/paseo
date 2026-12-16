import {
  DEFAULT_OPENROUTER_ELEVENLABS_VOICE,
  OPENROUTER_ELEVENLABS_VOICES,
} from "@getpaseo/protocol/speech/rpc-schemas";
import type { PersistedConfig } from "../../../persisted-config.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";

// Flash v2.5 is ElevenLabs' real-time model (about 100 ms to first audio) and speaks Vietnamese.
export const DEFAULT_ELEVENLABS_MODEL = "eleven_flash_v2_5";
// "Sarah", a premade voice every account has. Flash v2.5 picks the language from the text, so
// the same voice reads English and Vietnamese.
export const DEFAULT_ELEVENLABS_VOICE_ID = "EXAVITQu4vr4xnSDxMaL";
export const DEFAULT_ELEVENLABS_BASE_URL = "https://api.elevenlabs.io";
// The same model and voice through OpenRouter's OpenAI-style `audio/speech` endpoint, which
// names voices instead of using ElevenLabs voice ids.
export const OPENROUTER_ELEVENLABS_MODEL = "elevenlabs/eleven-flash-v2.5";
export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** `direct` is ELEVENLABS_API_KEY against ElevenLabs; `openrouter` is OPENROUTER_API_KEY. */
export type ElevenLabsRoute = "direct" | "openrouter";

export interface ElevenLabsTtsConfig {
  route: ElevenLabsRoute;
  apiKey: string;
  /** An ElevenLabs voice id on the direct route, a voice name on the OpenRouter route. */
  voiceId: string;
  model: string;
  baseUrl: string;
}

export function firstString(...values: (string | undefined)[]): string | undefined {
  return values.map((value) => value?.trim()).find((value) => Boolean(value));
}

/**
 * Which key the host has. The direct key wins because it skips OpenRouter's extra hop.
 * Without either, ElevenLabs has no route and read-back uses the local voice.
 */
export function selectElevenLabsRoute(env: NodeJS.ProcessEnv): ElevenLabsRoute | undefined {
  if (firstString(env.ELEVENLABS_API_KEY)) return "direct";
  if (firstString(env.OPENROUTER_API_KEY)) return "openrouter";
  return undefined;
}

/**
 * The keys are read from `ELEVENLABS_API_KEY` and `OPENROUTER_API_KEY` only. config.json never
 * holds them: the file is readable by every client that edits settings, and the daemon
 * environment is where the host owner already keeps provider keys. Without a key this returns
 * undefined and voice read-back uses the local voice.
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
  const route = selectElevenLabsRoute(env);
  if (!route) return undefined;
  const site = persisted.features?.voiceMode?.tts;
  const configured = site?.provider === "elevenlabs" ? site : undefined;
  const requestedVoice = firstString(env.ELEVENLABS_VOICE_ID, configured?.voice);
  if (route === "openrouter") {
    // The saved model names an ElevenLabs model id, which OpenRouter does not take, and a
    // saved ElevenLabs voice id is not one of its voice names; both fall back to the defaults.
    const name = requestedVoice?.toLowerCase();
    return {
      route,
      apiKey: firstString(env.OPENROUTER_API_KEY)!,
      voiceId:
        OPENROUTER_ELEVENLABS_VOICES.find((voice) => voice === name) ??
        DEFAULT_OPENROUTER_ELEVENLABS_VOICE,
      model: OPENROUTER_ELEVENLABS_MODEL,
      baseUrl: firstString(env.OPENROUTER_BASE_URL) ?? DEFAULT_OPENROUTER_BASE_URL,
    };
  }
  return {
    route,
    apiKey: firstString(env.ELEVENLABS_API_KEY)!,
    voiceId: requestedVoice ?? DEFAULT_ELEVENLABS_VOICE_ID,
    model: firstString(configured?.model) ?? DEFAULT_ELEVENLABS_MODEL,
    baseUrl: firstString(env.ELEVENLABS_BASE_URL) ?? DEFAULT_ELEVENLABS_BASE_URL,
  };
}
