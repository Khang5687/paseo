import { describe, expect, test, vi } from "vitest";
import { configurationEnvironment } from "../config-environment.js";
import { PersistedConfigSchema } from "../persisted-config.js";
import {
  createSpeechSettingsOwner,
  mergeSpeechSettingsPatch,
  readSpeechSettings,
} from "./speech-settings.js";

describe("speech settings with Mistral", () => {
  test("the Mistral key reaches the settings read, for Voxtral and for the word cleanup", () => {
    const persisted = mergeSpeechSettingsPatch(PersistedConfigSchema.parse({}), {
      voiceMode: { stt: { provider: "mistral" } },
    });
    // The daemon reads settings from the filtered environment, not from process.env.
    const read = readSpeechSettings(
      persisted,
      configurationEnvironment({ MISTRAL_VIBE_API_KEY: "mistral-secret" }),
    );

    expect(read.features.voiceMode.stt).toEqual({ provider: "mistral", hasApiKey: true });
    expect(read.features.voiceMode.cleanup?.hasApiKey).toBe(true);
    expect(JSON.stringify(read)).not.toContain("mistral-secret");
    expect(readSpeechSettings(persisted, {}).features.voiceMode.stt).toEqual({
      provider: "mistral",
      hasApiKey: false,
    });
  });
});

describe("speech settings with a Voxtral voice", () => {
  test("choosing Voxtral for read-back saves the voice and reports only whether the key is set", () => {
    const persisted = mergeSpeechSettingsPatch(PersistedConfigSchema.parse({}), {
      voiceMode: { tts: { provider: "mistral", voice: "voice_3144" } },
    });

    expect(persisted.features?.voiceMode?.tts).toEqual({
      provider: "mistral",
      voice: "voice_3144",
    });
    const read = readSpeechSettings(persisted, { MISTRAL_VIBE_API_KEY: "mistral-secret" });
    expect(read.features.voiceMode.tts).toEqual({
      provider: "mistral",
      voice: "voice_3144",
      hasApiKey: true,
    });
  });
});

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

describe("speech settings with dictation following voice mode", () => {
  const scribeVoice = PersistedConfigSchema.parse({
    features: { voiceMode: { stt: { provider: "elevenlabs" } } },
  });

  test("unset dictation reports that it follows, and voice mode's provider as its own", () => {
    const read = readSpeechSettings(scribeVoice, { ELEVENLABS_API_KEY: "xi-secret" });

    expect(read.features.dictation.sttFollowsVoiceMode).toBe(true);
    expect(read.features.dictation.stt).toEqual(
      expect.objectContaining({ provider: "elevenlabs", hasApiKey: true }),
    );
  });

  test('choosing "voice" saves it, and choosing a provider of its own stops following', () => {
    const own = mergeSpeechSettingsPatch(scribeVoice, {
      dictation: { stt: { provider: "local" } },
    });
    expect(own.features?.dictation?.stt).toEqual({ provider: "local" });
    expect(readSpeechSettings(own, {}).features.dictation).toMatchObject({
      sttFollowsVoiceMode: false,
      stt: { provider: "local" },
    });

    const following = mergeSpeechSettingsPatch(own, { dictation: { stt: { provider: "voice" } } });
    expect(following.features?.dictation?.stt).toEqual({ provider: "voice" });
    expect(readSpeechSettings(following, {}).features.dictation.sttFollowsVoiceMode).toBe(true);
  });

  test("hearing the whole recording is on until switched off, and keeps following voice", () => {
    expect(readSpeechSettings(scribeVoice, {}).features.dictation.wholeRecording).toBe(true);

    const off = mergeSpeechSettingsPatch(scribeVoice, { dictation: { wholeRecording: false } });
    expect(off.features?.dictation).toEqual({ wholeRecording: false });
    expect(readSpeechSettings(off, {}).features.dictation).toMatchObject({
      wholeRecording: false,
      sttFollowsVoiceMode: true,
    });
  });

  test("a change to voice mode's speech-to-text reaches dictation on the next apply", () => {
    const reconfigure = vi.fn();
    const owner = createSpeechSettingsOwner({
      paseoHome: "/tmp/paseo-home",
      env: { ELEVENLABS_API_KEY: "xi-key" },
      speechService: { reconfigure },
    });
    const dictationProvider = () =>
      reconfigure.mock.lastCall?.[0].speechConfig.providers.dictationStt.provider;

    owner.apply(PersistedConfigSchema.parse({}));
    expect(dictationProvider()).toBe("local");

    owner.apply(
      mergeSpeechSettingsPatch(PersistedConfigSchema.parse({}), {
        voiceMode: { stt: { provider: "elevenlabs" } },
      }),
    );
    expect(dictationProvider()).toBe("elevenlabs");
  });
});

describe("speech settings for word cleanup", () => {
  test("cleanup defaults to the OMP subscription and reports OMP executable availability", () => {
    const persisted = PersistedConfigSchema.parse({});

    const available = readSpeechSettings(persisted, {}, { cleanupAvailable: true });
    const unavailable = readSpeechSettings(persisted, {}, { cleanupAvailable: false });

    expect(available.features.voiceMode.cleanup).toEqual({
      enabled: true,
      provider: "mistral-subscription",
      model: "mistral-subscription/zai-glm-5-3",
      timeoutMs: 5000,
      hasApiKey: true,
    });
    expect(unavailable.features.voiceMode.cleanup?.hasApiKey).toBe(false);
    // Direct reads without startup wiring stay permissive; production always passes the value.
    expect(readSpeechSettings(persisted, {}).features.voiceMode.cleanup?.hasApiKey).toBe(true);
  });

  test("cleanup availability comes from the settings owner, not provider keys", () => {
    const owner = createSpeechSettingsOwner({
      paseoHome: "/tmp/paseo-home",
      env: { MISTRAL_VIBE_API_KEY: "mistral-secret" },
      speechService: { reconfigure: vi.fn() },
      cleanupAvailable: false,
    });
    expect(owner.read(PersistedConfigSchema.parse({})).features.voiceMode.cleanup).toEqual(
      expect.objectContaining({ hasApiKey: false }),
    );
  });

  test("turning cleanup off keeps its other fields, and a timeout out of range is refused", () => {
    const persisted = mergeSpeechSettingsPatch(PersistedConfigSchema.parse({}), {
      voiceMode: { cleanup: { model: "mistral-small-latest" } },
    });

    const off = mergeSpeechSettingsPatch(persisted, { voiceMode: { cleanup: { enabled: false } } });

    expect(off.features?.voiceMode?.cleanup).toEqual({
      enabled: false,
      model: "mistral-small-latest",
    });
    expect(readSpeechSettings(off, {}).features.voiceMode.cleanup).toEqual(
      expect.objectContaining({ enabled: false, model: "mistral-small-latest" }),
    );
    expect(() =>
      mergeSpeechSettingsPatch(off, { voiceMode: { cleanup: { timeoutMs: 60_000 } } }),
    ).toThrow();
  });
});
