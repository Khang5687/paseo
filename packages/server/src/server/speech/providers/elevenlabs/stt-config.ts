import type { PersistedConfig } from "../../../persisted-config.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import { DEFAULT_ELEVENLABS_BASE_URL, firstString } from "./config.js";

// Scribe v3 Live follows a speaker who switches languages mid-sentence (`multilang_mode`).
export const DEFAULT_ELEVENLABS_STT_MODEL = "scribe_v3_live";

/**
 * Words Scribe should expect: the spoken send word "over" (`send-words.ts`), and names and terms
 * of the owner's work that general speech models get wrong. A site's `keyterms` are added to
 * these.
 */
export const DEFAULT_ELEVENLABS_KEYTERMS: readonly string[] = [
  "Paseo",
  "Omen",
  "Jarvis",
  "subagent",
  "worktree",
  "fork",
  "OMP",
  "Claude",
  "Opus",
  "FitUp",
  "Fretz",
  "Codex",
  "APK",
  "daemon",
  "over",
];

// The realtime API's limits (keyterm prompting docs, checked 2026-12-13): at most 100 keyterms
// and 1000 characters in total. Past them it rejects the connection, so the list is cut here.
export const ELEVENLABS_REALTIME_MAX_KEYTERMS = 100;
export const ELEVENLABS_REALTIME_MAX_KEYTERM_CHARS = 1000;

export interface ElevenLabsSttConfig {
  apiKey: string;
  /** `wss://` origin of the realtime API. */
  baseUrl: string;
  model: string;
  keyterms: string[];
  /** Only when the site sets one: Scribe detects the language, and follows switches, without it. */
  language?: string;
}

export interface ElevenLabsSttSiteConfigs {
  voice?: ElevenLabsSttConfig;
  dictation?: ElevenLabsSttConfig;
}

/** Defaults first, then the site's own, without repeats and within the realtime limits. */
export function buildElevenLabsKeyterms(extra: readonly string[] | undefined): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  let chars = 0;
  for (const raw of [...DEFAULT_ELEVENLABS_KEYTERMS, ...(extra ?? [])]) {
    const term = raw.trim();
    const key = term.toLowerCase();
    if (!term || seen.has(key)) continue;
    if (terms.length >= ELEVENLABS_REALTIME_MAX_KEYTERMS) break;
    if (chars + term.length > ELEVENLABS_REALTIME_MAX_KEYTERM_CHARS) break;
    seen.add(key);
    terms.push(term);
    chars += term.length;
  }
  return terms;
}

/** `https://api.elevenlabs.io` (the TTS base URL) as the realtime API's `wss://` origin. */
export function toRealtimeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/^http(s?):\/\//i, (_match, secure: string) => `ws${secure}://`);
}

/**
 * Scribe takes only ELEVENLABS_API_KEY: OpenRouter has no realtime speech-to-text. Without the key
 * a site set to ElevenLabs gets no config, and the local model hears alone.
 */
export function resolveElevenLabsSttConfig(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
  providers: RequestedSpeechProviders;
}): ElevenLabsSttSiteConfigs | undefined {
  const { env, persisted, providers } = params;
  const apiKey = firstString(env.ELEVENLABS_API_KEY);
  if (!apiKey) return undefined;
  const baseUrl = toRealtimeBaseUrl(
    firstString(env.ELEVENLABS_BASE_URL) ?? DEFAULT_ELEVENLABS_BASE_URL,
  );
  const siteConfig = (
    requested: RequestedSpeechProviders["voiceStt"],
    site: NonNullable<NonNullable<PersistedConfig["features"]>["dictation"]>["stt"],
  ): ElevenLabsSttConfig | undefined => {
    if (requested.provider !== "elevenlabs" || requested.enabled === false) return undefined;
    const configured = site?.provider === "elevenlabs" ? site : undefined;
    const language = firstString(configured?.language);
    return {
      apiKey,
      baseUrl,
      model: firstString(configured?.model) ?? DEFAULT_ELEVENLABS_STT_MODEL,
      keyterms: buildElevenLabsKeyterms(configured?.keyterms),
      ...(language ? { language } : {}),
    };
  };
  const voice = siteConfig(providers.voiceStt, persisted.features?.voiceMode?.stt);
  const dictation = siteConfig(providers.dictationStt, persisted.features?.dictation?.stt);
  if (!voice && !dictation) return undefined;
  return { ...(voice ? { voice } : {}), ...(dictation ? { dictation } : {}) };
}
