import pino from "pino";
import { describe, expect, test } from "vitest";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import { initializeLocalSpeechServices } from "./runtime.js";

function providers(voiceTts: RequestedSpeechProviders["voiceTts"]): RequestedSpeechProviders {
  return {
    dictationStt: { provider: "local", explicit: false, enabled: false },
    voiceTurnDetection: { provider: "local", explicit: false, enabled: false },
    voiceStt: { provider: "openai", explicit: true, enabled: true },
    voiceTts,
  };
}

async function initialize(voiceTts: RequestedSpeechProviders["voiceTts"]) {
  const result = await initializeLocalSpeechServices({
    providers: providers(voiceTts),
    speechConfig: {
      providers: providers(voiceTts),
      localModelsDir: "/tmp/agent-el-models",
      local: {
        modelsDir: "/tmp/agent-el-models",
        models: {
          dictationStt: "parakeet-tdt-0.6b-v2-int8",
          voiceStt: "parakeet-tdt-0.6b-v2-int8",
          voiceTts: "kokoro-en-v0_19",
        },
      },
    },
    logger: pino({ level: "silent" }),
  });
  result.cleanup();
  return result;
}

describe("initializeLocalSpeechServices voice read-back", () => {
  test("the local voice is the read-back voice when it is selected", async () => {
    const result = await initialize({ provider: "local", explicit: true, enabled: true });

    expect(result.ttsService).not.toBeNull();
    expect(result.ttsService).toBe(result.localVoiceTtsProvider);
    expect(result.localModelConfig?.defaultModelIds).toEqual(["kokoro-en-v0_19"]);
  });

  test.each(["elevenlabs", "mistral"] as const)(
    "with %s selected the local voice stands by, installed but not the read-back voice",
    async (provider) => {
      const result = await initialize({ provider, explicit: true, enabled: true });

      expect(result.ttsService).toBeNull();
      expect(result.localVoiceTtsProvider).not.toBeNull();
      expect(result.localModelConfig?.defaultModelIds).toEqual(["kokoro-en-v0_19"]);
    },
  );

  test("with OpenAI selected no local voice is made", async () => {
    const result = await initialize({ provider: "openai", explicit: true, enabled: true });

    expect(result.localVoiceTtsProvider).toBeNull();
    expect(result.localModelConfig?.defaultModelIds).toEqual([]);
  });
});
