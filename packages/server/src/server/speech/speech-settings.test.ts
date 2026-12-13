import { describe, expect, test } from "vitest";
import { PersistedConfigSchema } from "../persisted-config.js";
import { mergeSpeechSettingsPatch, readSpeechSettings } from "./speech-settings.js";

describe("speech settings with ElevenLabs", () => {
  test("choosing ElevenLabs for read-back saves the provider and voice, and replaces the old provider's fields", () => {
    const persisted = PersistedConfigSchema.parse({
      features: { voiceMode: { tts: { provider: "local", speakerId: 3 } } },
    });

    const merged = mergeSpeechSettingsPatch(persisted, {
      voiceMode: { tts: { provider: "elevenlabs", voice: " abc " } },
    });

    expect(merged.features?.voiceMode?.tts).toEqual({ provider: "elevenlabs", voice: "abc" });
  });

  test("an API key cannot be saved to config.json", () => {
    expect(() =>
      mergeSpeechSettingsPatch(PersistedConfigSchema.parse({}), {
        voiceMode: { tts: { provider: "elevenlabs", apiKey: "xi-key" } },
      }),
    ).toThrow();
  });

  test("speech-to-text can use ElevenLabs Scribe, and only the ElevenLabs key counts for it", () => {
    const persisted = mergeSpeechSettingsPatch(PersistedConfigSchema.parse({}), {
      voiceMode: { stt: { provider: "elevenlabs" } },
    });

    expect(
      readSpeechSettings(persisted, { ELEVENLABS_API_KEY: "xi-secret" }).features.voiceMode.stt,
    ).toEqual(expect.objectContaining({ provider: "elevenlabs", hasApiKey: true }));
    const openRouterOnly = readSpeechSettings(persisted, { OPENROUTER_API_KEY: "or-secret" });
    expect(openRouterOnly.features.voiceMode.stt).toEqual(
      expect.objectContaining({ provider: "elevenlabs", hasApiKey: false }),
    );
    expect(openRouterOnly.features.voiceMode.stt).not.toHaveProperty("route");
  });

  test("turn detection cannot use ElevenLabs", () => {
    expect(() =>
      mergeSpeechSettingsPatch(PersistedConfigSchema.parse({}), {
        voiceMode: { turnDetection: { provider: "elevenlabs" } },
      }),
    ).toThrow();
  });

  test("reports whether the daemon found the key, never the key, and which env var fixes the voice", () => {
    const persisted = PersistedConfigSchema.parse({
      features: { voiceMode: { tts: { provider: "elevenlabs" } } },
    });

    const withKey = readSpeechSettings(persisted, {
      ELEVENLABS_API_KEY: "xi-secret",
      ELEVENLABS_VOICE_ID: "v",
    });
    const withoutKey = readSpeechSettings(persisted, {});

    expect(withKey.features.voiceMode.tts).toEqual({
      provider: "elevenlabs",
      hasApiKey: true,
      route: "direct",
    });
    expect(JSON.stringify(withKey)).not.toContain("xi-secret");
    expect(withKey.envOverrides["features.voiceMode.tts.voice"]).toBe("ELEVENLABS_VOICE_ID");
    expect(withoutKey.features.voiceMode.tts).toEqual({ provider: "elevenlabs", hasApiKey: false });
  });

  test("says the OpenRouter route is in use when only OPENROUTER_API_KEY is set, and never reports the key", () => {
    const persisted = PersistedConfigSchema.parse({
      features: { voiceMode: { tts: { provider: "elevenlabs", voice: "george" } } },
    });

    const openRouter = readSpeechSettings(persisted, { OPENROUTER_API_KEY: "or-secret" });
    const both = readSpeechSettings(persisted, {
      OPENROUTER_API_KEY: "or-secret",
      ELEVENLABS_API_KEY: "xi-secret",
    });

    expect(openRouter.features.voiceMode.tts).toEqual({
      provider: "elevenlabs",
      voice: "george",
      hasApiKey: true,
      route: "openrouter",
    });
    expect(JSON.stringify(openRouter)).not.toContain("or-secret");
    expect(both.features.voiceMode.tts).toMatchObject({ route: "direct" });
  });

  test("an OpenRouter API key cannot be saved to config.json", () => {
    expect(() =>
      mergeSpeechSettingsPatch(PersistedConfigSchema.parse({}), {
        voiceMode: { tts: { provider: "elevenlabs", apiKey: "or-key" } },
      }),
    ).toThrow();
  });
});
