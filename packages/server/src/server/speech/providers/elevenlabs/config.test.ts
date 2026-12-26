import { describe, expect, test } from "vitest";
import { PersistedConfigSchema } from "../../../persisted-config.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import {
  DEFAULT_ELEVENLABS_BASE_URL,
  DEFAULT_ELEVENLABS_MODEL,
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_OPENROUTER_BASE_URL,
  OPENROUTER_ELEVENLABS_MODEL,
  resolveElevenLabsSpeechConfig,
  selectElevenLabsRoute,
} from "./config.js";

function providers(voiceTts: RequestedSpeechProviders["voiceTts"]): RequestedSpeechProviders {
  return {
    dictationStt: { provider: "local", explicit: false },
    voiceTurnDetection: { provider: "local", explicit: false },
    voiceStt: { provider: "local", explicit: false },
    voiceTts,
  };
}
const ELEVENLABS = providers({ provider: "elevenlabs", explicit: true, enabled: true });

function resolve(
  input: unknown,
  env: NodeJS.ProcessEnv,
  requested: RequestedSpeechProviders = ELEVENLABS,
) {
  return resolveElevenLabsSpeechConfig({
    persisted: PersistedConfigSchema.parse(input),
    env,
    providers: requested,
  });
}

describe("resolveElevenLabsSpeechConfig", () => {
  test("uses the flash model and the default voice when only the key is set", () => {
    expect(resolve({}, { ELEVENLABS_API_KEY: " xi-key " })).toEqual({
      route: "direct",
      apiKey: "xi-key",
      voiceId: DEFAULT_ELEVENLABS_VOICE_ID,
      model: DEFAULT_ELEVENLABS_MODEL,
      baseUrl: DEFAULT_ELEVENLABS_BASE_URL,
    });
  });

  test("without a direct key, the OpenRouter key picks the OpenRouter route with its model and default voice", () => {
    expect(resolve({}, { OPENROUTER_API_KEY: " or-key " })).toEqual({
      route: "openrouter",
      apiKey: "or-key",
      voiceId: "sarah",
      model: OPENROUTER_ELEVENLABS_MODEL,
      baseUrl: DEFAULT_OPENROUTER_BASE_URL,
    });
  });

  test("the direct key wins when both keys are set", () => {
    const env = { ELEVENLABS_API_KEY: "xi-key", OPENROUTER_API_KEY: "or-key" };
    expect(selectElevenLabsRoute(env)).toBe("direct");
    expect(resolve({}, env)).toMatchObject({ route: "direct", apiKey: "xi-key" });
    expect(selectElevenLabsRoute({ OPENROUTER_API_KEY: "or-key" })).toBe("openrouter");
    expect(selectElevenLabsRoute({ ELEVENLABS_API_KEY: " ", OPENROUTER_API_KEY: " " })).toBe(
      undefined,
    );
  });

  test("on the OpenRouter route the voice must be one of its names; anything else becomes Sarah", () => {
    const saved = (voice: string) => ({
      features: {
        voiceMode: { tts: { provider: "elevenlabs", voice, model: "eleven_turbo_v2_5" } },
      },
    });
    const env = { OPENROUTER_API_KEY: "k" };
    expect(resolve(saved("George"), env)).toMatchObject({ voiceId: "george" });
    expect(resolve(saved("EXAVITQu4vr4xnSDxMaL"), env)).toMatchObject({ voiceId: "sarah" });
    expect(resolve(saved("x"), { ...env, ELEVENLABS_VOICE_ID: "will" })).toMatchObject({
      voiceId: "will",
      model: OPENROUTER_ELEVENLABS_MODEL,
    });
    expect(resolve({}, { ...env, OPENROUTER_BASE_URL: "http://127.0.0.1:9/v1" })).toMatchObject({
      baseUrl: "http://127.0.0.1:9/v1",
    });
  });

  test("an OpenRouter key does nothing while another provider is selected or voice mode is off", () => {
    const local = providers({ provider: "local", explicit: false, enabled: true });
    const off = providers({ provider: "elevenlabs", explicit: true, enabled: false });
    expect(resolve({}, { OPENROUTER_API_KEY: "k" }, local)).toBeUndefined();
    expect(resolve({}, { OPENROUTER_API_KEY: "k" }, off)).toBeUndefined();
  });

  test("without a key there is no ElevenLabs voice", () => {
    expect(resolve({}, {})).toBeUndefined();
    expect(resolve({}, { ELEVENLABS_API_KEY: "  " })).toBeUndefined();
  });

  test("a key does nothing while another provider is selected", () => {
    const local = providers({ provider: "local", explicit: false, enabled: true });
    expect(resolve({}, { ELEVENLABS_API_KEY: "xi-key" }, local)).toBeUndefined();
  });

  test("a key does nothing while voice mode is off", () => {
    const off = providers({ provider: "elevenlabs", explicit: true, enabled: false });
    expect(resolve({}, { ELEVENLABS_API_KEY: "xi-key" }, off)).toBeUndefined();
  });

  test("the saved voice and model apply, and the voice env var wins over the saved voice", () => {
    const persisted = {
      features: {
        voiceMode: { tts: { provider: "elevenlabs", voice: "saved-voice", model: "saved-model" } },
      },
    };

    expect(resolve(persisted, { ELEVENLABS_API_KEY: "k" })).toMatchObject({
      voiceId: "saved-voice",
      model: "saved-model",
    });
    expect(
      resolve(persisted, { ELEVENLABS_API_KEY: "k", ELEVENLABS_VOICE_ID: "env-voice" }),
    ).toMatchObject({ voiceId: "env-voice" });
  });

  test("the host can point at another ElevenLabs endpoint", () => {
    expect(
      resolve({}, { ELEVENLABS_API_KEY: "k", ELEVENLABS_BASE_URL: "http://127.0.0.1:9" }),
    ).toMatchObject({ baseUrl: "http://127.0.0.1:9" });
  });

  test("an API key in config.json is refused, so a key never lands in the file", () => {
    expect(
      PersistedConfigSchema.safeParse({
        features: { voiceMode: { tts: { provider: "elevenlabs", apiKey: "xi-key" } } },
      }).success,
    ).toBe(false);
  });
});
