import { describe, expect, test } from "vitest";
import { PersistedConfigSchema } from "../../../persisted-config.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import {
  DEFAULT_ELEVENLABS_BASE_URL,
  DEFAULT_ELEVENLABS_MODEL,
  DEFAULT_ELEVENLABS_VOICE_ID,
  resolveElevenLabsSpeechConfig,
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
      apiKey: "xi-key",
      voiceId: DEFAULT_ELEVENLABS_VOICE_ID,
      model: DEFAULT_ELEVENLABS_MODEL,
      baseUrl: DEFAULT_ELEVENLABS_BASE_URL,
    });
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
