import path from "node:path";

import { describe, expect, test } from "vitest";

import { PersistedConfigSchema } from "../persisted-config.js";
import { resolveSpeechConfig } from "./speech-config-resolver.js";

describe("resolveSpeechConfig", () => {
  test("resolves local-first defaults with voice mode off until turned on", () => {
    const paseoHome = "/tmp/paseo-home";
    const persisted = PersistedConfigSchema.parse({});
    const env = {} as NodeJS.ProcessEnv;

    const result = resolveSpeechConfig({
      paseoHome,
      env,
      persisted,
    });

    expect(result.openai).toBeUndefined();
    expect(result.speech.providers.dictationStt).toEqual({
      provider: "local",
      explicit: false,
      enabled: true,
    });
    expect(result.speech.providers.voiceTurnDetection).toEqual({
      provider: "local",
      explicit: false,
      enabled: false,
    });
    expect(result.speech.providers.voiceStt).toEqual({
      provider: "local",
      explicit: false,
      enabled: false,
    });
    expect(result.speech.providers.voiceTts).toEqual({
      provider: "local",
      explicit: false,
      enabled: false,
    });
    expect(result.speech.local).toEqual({
      modelsDir: path.join(paseoHome, "models", "local-speech"),
      models: {
        dictationStt: "parakeet-tdt-0.6b-v2-int8",
        voiceStt: "parakeet-tdt-0.6b-v2-int8",
        voiceTts: "kokoro-en-v0_19",
        voiceTtsSpeakerId: 0,
      },
    });
    expect(result.speech.local?.models.dictationStt).toBe("parakeet-tdt-0.6b-v2-int8");
    expect(result.speech.local?.models.voiceStt).toBe("parakeet-tdt-0.6b-v2-int8");
    expect(result.speech.local?.models.voiceTts).toBe("kokoro-en-v0_19");
    expect(result.speech.local?.models.voiceTtsSpeakerId).toBe(0);
    expect(result.speech.sttLanguages).toEqual({
      dictation: undefined,
      voice: "en",
    });
  });

  test("resolves feature-scoped local speech settings", () => {
    const persisted = PersistedConfigSchema.parse({
      features: {
        voiceMode: {
          enabled: true,
          turnDetection: { provider: "local" },
          stt: { provider: "openai", apiKey: "persisted-key", model: "gpt-4o-transcribe" },
        },
      },
    });
    const env = {
      PASEO_DICTATION_LOCAL_STT_MODEL: "parakeet-tdt-0.6b-v2-int8",
      PASEO_VOICE_LOCAL_STT_MODEL: "parakeet-tdt-0.6b-v2-int8",
      PASEO_VOICE_LOCAL_TTS_MODEL: "kokoro-en-v0_19",
      PASEO_VOICE_LOCAL_TTS_SPEAKER_ID: "5",
      PASEO_DICTATION_LANGUAGE: "es",
      PASEO_VOICE_LANGUAGE: "pt",
      PASEO_LOCAL_MODELS_DIR: "/tmp/models",
      OPENAI_API_KEY: "env-key",
      PASEO_VOICE_STT_PROVIDER: "openai",
      PASEO_DICTATION_STT_PROVIDER: "local",
      PASEO_VOICE_TTS_PROVIDER: "local",
    } as NodeJS.ProcessEnv;

    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env,
      persisted,
    });

    expect(result.speech.local).toEqual({
      modelsDir: "/tmp/models",
      models: {
        dictationStt: "parakeet-tdt-0.6b-v2-int8",
        voiceStt: "parakeet-tdt-0.6b-v2-int8",
        voiceTts: "kokoro-en-v0_19",
        voiceTtsSpeakerId: 5,
      },
    });
    expect(result.speech.providers.dictationStt).toEqual({
      provider: "local",
      explicit: true,
      enabled: true,
    });
    expect(result.speech.providers.voiceStt).toEqual({
      provider: "openai",
      explicit: true,
      enabled: true,
    });
    expect(result.speech.providers.voiceTurnDetection).toEqual({
      provider: "local",
      explicit: true,
      enabled: true,
    });
    expect(result.speech.providers.voiceTts).toEqual({
      provider: "local",
      explicit: true,
      enabled: true,
    });
    expect(result.speech.local?.models.dictationStt).toBe("parakeet-tdt-0.6b-v2-int8");
    expect(result.speech.local?.models.voiceStt).toBe("parakeet-tdt-0.6b-v2-int8");
    expect(result.speech.local?.models.voiceTts).toBe("kokoro-en-v0_19");
    expect(result.speech.local?.models.voiceTtsSpeakerId).toBe(5);
    expect(result.speech.sttLanguages).toEqual({
      dictation: "es",
      voice: "pt",
    });
    expect(result.openai?.stt?.apiKey).toBe("persisted-key");
    expect(result.openai?.tts).toBeUndefined();
    expect(result.openai?.stt?.model).toBe("gpt-transcribe");
  });

  test("resolves the local TTS thread count: env over config, absent when unset, bounded", () => {
    const persisted = PersistedConfigSchema.parse({
      features: { voiceMode: { tts: { provider: "local", numThreads: 3 } } },
    });
    const models = (env: Record<string, string>, config = persisted) =>
      resolveSpeechConfig({ paseoHome: "/tmp/paseo-home", env, persisted: config }).speech.local
        ?.models;

    expect(models({})?.voiceTtsThreads).toBe(3);
    expect(models({ PASEO_VOICE_LOCAL_TTS_THREADS: "5" })?.voiceTtsThreads).toBe(5);
    expect(
      models({ PASEO_LOCAL_MODELS_DIR: "/tmp/models" }, PersistedConfigSchema.parse({}))
        ?.voiceTtsThreads,
    ).toBeUndefined();
    expect(() => models({ PASEO_VOICE_LOCAL_TTS_THREADS: "0" })).toThrow();
    expect(() =>
      PersistedConfigSchema.parse({
        features: { voiceMode: { tts: { provider: "local", numThreads: 64 } } },
      }),
    ).toThrow();
  });

  test.each(["local", "openai"])(
    "resolves STT language from env, settings, and voice-to-dictation fallback (%s)",
    (provider) => {
      const persisted = PersistedConfigSchema.parse({
        features: {
          dictation: {
            stt: {
              provider,
              language: "fr",
            },
          },
          voiceMode: {
            stt: {
              provider,
              language: "de",
            },
          },
        },
      });

      const result = resolveSpeechConfig({
        paseoHome: "/tmp/paseo-home",
        env: {
          PASEO_DICTATION_LANGUAGE: "es",
          PASEO_VOICE_LANGUAGE: "  ",
        } as NodeJS.ProcessEnv,
        persisted,
      });

      expect(result.speech.sttLanguages).toEqual({
        dictation: "es",
        voice: "es",
      });
    },
  );

  test("includes local provider config for local turn detection with OpenAI voice STT/TTS", () => {
    const persisted = PersistedConfigSchema.parse({
      features: {
        dictation: { enabled: false },
        voiceMode: {
          enabled: true,
          stt: { provider: "openai", apiKey: "test-key", model: "gpt-4o-transcribe" },
          tts: { provider: "openai", apiKey: "test-key", model: "gpt-4o-mini-tts", voice: "alloy" },
        },
      },
    });

    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: {} as NodeJS.ProcessEnv,
      persisted,
    });

    expect(result.speech.providers.voiceTurnDetection).toEqual({
      provider: "local",
      explicit: false,
      enabled: true,
    });
    expect(result.speech.providers.voiceStt).toEqual({
      provider: "openai",
      explicit: true,
      enabled: true,
    });
    expect(result.speech.providers.voiceTts).toEqual({
      provider: "openai",
      explicit: true,
      enabled: true,
    });
    // Unset dictation follows voice mode's speech-to-text, even while it is off.
    expect(result.speech.providers.dictationStt).toEqual({
      provider: "openai",
      explicit: true,
      enabled: false,
    });
    // Turn detection is always local, so the local provider config must be
    // present even when no speech site uses the local provider and no
    // models directory is configured; otherwise voice mode reports
    // turn_detection_unavailable.
    expect(result.speech.local).toEqual({
      modelsDir: path.join("/tmp/paseo-home", "models", "local-speech"),
      models: {
        dictationStt: "parakeet-tdt-0.6b-v2-int8",
        voiceStt: "parakeet-tdt-0.6b-v2-int8",
        voiceTts: "kokoro-en-v0_19",
        voiceTtsSpeakerId: 0,
      },
    });
  });

  test("includes local provider config for local turn detection with dictation on OpenAI", () => {
    const persisted = PersistedConfigSchema.parse({
      features: {
        dictation: {
          enabled: true,
          stt: { provider: "openai", apiKey: "test-key", model: "gpt-4o-transcribe" },
        },
        voiceMode: {
          enabled: true,
          stt: { provider: "openai", apiKey: "test-key", model: "gpt-4o-transcribe" },
          tts: { provider: "openai", apiKey: "test-key", model: "gpt-4o-mini-tts", voice: "alloy" },
        },
      },
    });

    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: {} as NodeJS.ProcessEnv,
      persisted,
    });

    expect(result.speech.providers.voiceTurnDetection).toEqual({
      provider: "local",
      explicit: false,
      enabled: true,
    });
    expect(result.speech.local).toEqual({
      modelsDir: path.join("/tmp/paseo-home", "models", "local-speech"),
      models: {
        dictationStt: "parakeet-tdt-0.6b-v2-int8",
        voiceStt: "parakeet-tdt-0.6b-v2-int8",
        voiceTts: "kokoro-en-v0_19",
        voiceTtsSpeakerId: 0,
      },
    });
  });

  test("omits local provider config when voice mode is off and no speech site is local", () => {
    const persisted = PersistedConfigSchema.parse({
      features: {
        dictation: { enabled: false },
        voiceMode: {
          enabled: false,
          stt: { provider: "openai", apiKey: "test-key", model: "gpt-4o-transcribe" },
          tts: { provider: "openai", apiKey: "test-key", model: "gpt-4o-mini-tts", voice: "alloy" },
        },
      },
    });

    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: {} as NodeJS.ProcessEnv,
      persisted,
    });

    expect(result.speech.providers.voiceTurnDetection).toEqual({
      provider: "local",
      explicit: false,
      enabled: false,
    });
    expect(result.speech.local).toBeUndefined();
  });

  test("respects disabled dictation and voice mode feature flags", () => {
    const persisted = PersistedConfigSchema.parse({
      features: {
        dictation: { enabled: false },
        voiceMode: { enabled: false },
      },
    });

    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: {} as NodeJS.ProcessEnv,
      persisted,
    });

    expect(result.speech.providers.dictationStt).toEqual({
      provider: "local",
      explicit: false,
      enabled: false,
    });
    expect(result.speech.providers.voiceTurnDetection).toEqual({
      provider: "local",
      explicit: false,
      enabled: false,
    });
    expect(result.speech.providers.voiceStt).toEqual({
      provider: "local",
      explicit: false,
      enabled: false,
    });
    expect(result.speech.providers.voiceTts).toEqual({
      provider: "local",
      explicit: false,
      enabled: false,
    });
  });
});

describe("resolveSpeechConfig with ElevenLabs voice read-back", () => {
  const voiceOn = { features: { voiceMode: { enabled: true, tts: { provider: "elevenlabs" } } } };

  test("selects ElevenLabs for read-back, keeps the local voice config for the fallback, and reads the key from the environment", () => {
    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: { ELEVENLABS_API_KEY: "xi-key" } as NodeJS.ProcessEnv,
      persisted: PersistedConfigSchema.parse(voiceOn),
    });

    expect(result.speech.providers.voiceTts).toEqual({
      provider: "elevenlabs",
      explicit: true,
      enabled: true,
    });
    expect(result.speech.elevenlabs).toMatchObject({ apiKey: "xi-key" });
    expect(result.speech.local?.models.voiceTts).toBe("kokoro-en-v0_19");
    expect(result.openai).toBeUndefined();
  });

  test("has no ElevenLabs config without a key", () => {
    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: {} as NodeJS.ProcessEnv,
      persisted: PersistedConfigSchema.parse(voiceOn),
    });

    expect(result.speech.providers.voiceTts.provider).toBe("elevenlabs");
    expect(result.speech.elevenlabs).toBeUndefined();
  });

  test("the provider env vars select it for read-back and speech-to-text, never turn detection", () => {
    const persisted = PersistedConfigSchema.parse({});
    const resolve = (name: string) =>
      resolveSpeechConfig({
        paseoHome: "/tmp/paseo-home",
        env: { [name]: "elevenlabs" } as NodeJS.ProcessEnv,
        persisted,
      });

    expect(resolve("PASEO_VOICE_TTS_PROVIDER").speech.providers.voiceTts.provider).toBe(
      "elevenlabs",
    );
    expect(resolve("PASEO_VOICE_STT_PROVIDER").speech.providers.voiceStt.provider).toBe(
      "elevenlabs",
    );
    expect(resolve("PASEO_DICTATION_STT_PROVIDER").speech.providers.dictationStt.provider).toBe(
      "elevenlabs",
    );
    expect(() => resolve("PASEO_VOICE_TURN_DETECTION_PROVIDER")).toThrow();
  });
});

describe("resolveSpeechConfig with ElevenLabs Scribe speech-to-text", () => {
  const scribeOn = {
    features: {
      voiceMode: {
        enabled: true,
        stt: { provider: "elevenlabs", keyterms: ["Throwback32", "Paseo"] },
      },
    },
  };

  test("selects Scribe for voice, keeps the local model for the fallback, and adds the site's keyterms", () => {
    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: { ELEVENLABS_API_KEY: "xi-key" } as NodeJS.ProcessEnv,
      persisted: PersistedConfigSchema.parse(scribeOn),
    });

    expect(result.speech.providers.voiceStt).toEqual({
      provider: "elevenlabs",
      explicit: true,
      enabled: true,
    });
    const voice = result.speech.elevenlabsStt?.voice;
    expect(voice).toMatchObject({
      apiKey: "xi-key",
      baseUrl: "wss://api.elevenlabs.io",
      model: "scribe_v3_live",
    });
    expect(voice?.keyterms).toContain("Jarvis");
    expect(voice?.keyterms.at(-1)).toBe("Throwback32");
    expect(voice?.keyterms.filter((term) => term === "Paseo")).toHaveLength(1);
    expect(result.speech.local?.models.voiceStt).toBeDefined();
  });

  test("has no Scribe config without ELEVENLABS_API_KEY, even with the OpenRouter key", () => {
    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: { OPENROUTER_API_KEY: "or-key" } as NodeJS.ProcessEnv,
      persisted: PersistedConfigSchema.parse(scribeOn),
    });

    expect(result.speech.providers.voiceStt.provider).toBe("elevenlabs");
    expect(result.speech.elevenlabsStt).toBeUndefined();
    expect(result.speech.local).toBeDefined();
  });
});

describe("resolveSpeechConfig with Mistral Voxtral speech-to-text", () => {
  const voxtralOn = {
    features: {
      voiceMode: { enabled: true, stt: { provider: "mistral", keyterms: ["Throwback32"] } },
    },
  };

  test("selects Voxtral for voice and dictation, keeps the local model, and adds the site's keyterms", () => {
    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: { MISTRAL_VIBE_API_KEY: "mistral-key" } as NodeJS.ProcessEnv,
      persisted: PersistedConfigSchema.parse(voxtralOn),
    });

    const voice = result.speech.mistralStt?.voice;
    expect(voice).toMatchObject({
      apiKey: "mistral-key",
      baseUrl: "wss://api.mistral.ai",
      model: "voxtral-mini-transcribe-realtime-3-1",
    });
    expect(voice?.keyterms).toEqual(expect.arrayContaining(["over", "Throwback32"]));
    expect(result.speech.mistralStt?.dictation).toEqual(voice);
    expect(result.speech.local?.models.voiceStt).toBeDefined();
  });

  test("has no Voxtral config without the Mistral key", () => {
    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: {} as NodeJS.ProcessEnv,
      persisted: PersistedConfigSchema.parse(voxtralOn),
    });

    expect(result.speech.providers.voiceStt.provider).toBe("mistral");
    expect(result.speech.mistralStt).toBeUndefined();
    expect(result.speech.local).toBeDefined();
  });
});

describe("resolveSpeechConfig with Mistral Voxtral read-back", () => {
  const persisted = (voice?: string) =>
    PersistedConfigSchema.parse({
      features: {
        voiceMode: {
          enabled: true,
          tts: { provider: "mistral", ...(voice ? { voice } : {}) },
        },
      },
    });
  const env = { MISTRAL_VIBE_API_KEY: "mistral-key" } as NodeJS.ProcessEnv;

  test("speaks as Rob unless a voice is saved, and keeps the local voice for the fallback", () => {
    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env,
      persisted: persisted(),
    });

    expect(result.speech.mistralTts).toMatchObject({
      apiKey: "mistral-key",
      voiceId: "voice_485",
      model: "voxtral-mini-tts-3-1",
      baseUrl: "https://api.mistral.ai/v1/",
    });
    expect(result.speech.local?.models.voiceTts).toBeDefined();
    const saved = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env,
      persisted: persisted("voice_3144"),
    });
    expect(saved.speech.mistralTts?.voiceId).toBe("voice_3144");
  });

  test("has no Voxtral voice config without the Mistral key", () => {
    const result = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: {},
      persisted: persisted(),
    });

    expect(result.speech.providers.voiceTts.provider).toBe("mistral");
    expect(result.speech.mistralTts).toBeUndefined();
  });
});

describe("resolveSpeechConfig with dictation following voice mode", () => {
  const resolve = (config: unknown, env: Record<string, string> = {}) =>
    resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: env as NodeJS.ProcessEnv,
      persisted: PersistedConfigSchema.parse(config),
    });

  test("unset dictation uses voice mode's local model and language, even with voice mode off", () => {
    const result = resolve({
      features: {
        voiceMode: {
          stt: { provider: "local", model: "parakeet-tdt-0.6b-v3-int8", language: "vi" },
        },
      },
    });

    expect(result.speech.providers.dictationStt).toEqual({
      provider: "local",
      explicit: true,
      enabled: true,
    });
    expect(result.speech.local?.models.dictationStt).toBe("parakeet-tdt-0.6b-v3-int8");
    expect(result.speech.sttLanguages.dictation).toBe("vi");
  });

  test("unset dictation uses voice mode's Scribe with the same keyterms and the local model behind it", () => {
    const result = resolve(
      {
        features: {
          voiceMode: {
            enabled: true,
            stt: { provider: "elevenlabs", keyterms: ["Throwback32"] },
          },
        },
      },
      { ELEVENLABS_API_KEY: "xi-key" },
    );

    expect(result.speech.providers.dictationStt.provider).toBe("elevenlabs");
    // Dictation gets the recording endpoint on top; voice mode never does.
    expect(result.speech.elevenlabsStt?.dictation).toEqual({
      ...result.speech.elevenlabsStt?.voice,
      recordingUrl: "https://api.elevenlabs.io/v1/speech-to-text",
    });
    expect(result.speech.elevenlabsStt?.dictation?.keyterms).toContain("Throwback32");
    expect(result.speech.local?.models.dictationStt).toBeDefined();
  });

  test('"voice", in config or env, follows like unset', () => {
    const voice = { stt: { provider: "elevenlabs" } };
    const env = { ELEVENLABS_API_KEY: "xi-key" };
    const saved = resolve(
      { features: { dictation: { stt: { provider: "voice" } }, voiceMode: voice } },
      env,
    );
    const fromEnv = resolve(
      { features: { dictation: { stt: { provider: "local" } }, voiceMode: voice } },
      { ...env, PASEO_DICTATION_STT_PROVIDER: "voice" },
    );

    expect(saved.speech.providers.dictationStt.provider).toBe("elevenlabs");
    expect(fromEnv.speech.providers.dictationStt.provider).toBe("elevenlabs");
  });

  test("a provider of dictation's own wins, in config or env", () => {
    const voice = { stt: { provider: "elevenlabs" } };
    const env = { ELEVENLABS_API_KEY: "xi-key" };
    const saved = resolve(
      {
        features: {
          dictation: { stt: { provider: "local", model: "whisper-base" } },
          voiceMode: voice,
        },
      },
      env,
    );
    const fromEnv = resolve(
      { features: { voiceMode: voice } },
      { ...env, PASEO_DICTATION_STT_PROVIDER: "local" },
    );

    expect(saved.speech.providers.dictationStt).toEqual({
      provider: "local",
      explicit: true,
      enabled: true,
    });
    expect(saved.speech.local?.models.dictationStt).toBe("whisper-base");
    expect(saved.speech.elevenlabsStt?.dictation).toBeUndefined();
    expect(fromEnv.speech.providers.dictationStt.provider).toBe("local");
    expect(fromEnv.speech.elevenlabsStt?.dictation).toBeUndefined();
  });

  test("follows voice mode's env provider and model", () => {
    const result = resolve(
      {},
      {
        PASEO_VOICE_STT_PROVIDER: "local",
        PASEO_VOICE_LOCAL_STT_MODEL: "parakeet-tdt-110m-en-int8",
        PASEO_DICTATION_LOCAL_STT_MODEL: "whisper-base",
      },
    );

    expect(result.speech.providers.dictationStt.explicit).toBe(true);
    expect(result.speech.local?.models.dictationStt).toBe("parakeet-tdt-110m-en-int8");
  });
});
