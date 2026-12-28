import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";

import type { PaseoSpeechConfig } from "../bootstrap.js";
import { PersistedConfigSchema } from "../persisted-config.js";
import type { LocalSpeechModelId } from "./providers/local/models.js";
import type { InitializedLocalSpeech } from "./providers/local/runtime.js";
import { resolveSpeechConfig } from "./speech-config-resolver.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
  TextToSpeechProvider,
} from "./speech-provider.js";
import type { TurnDetectionProvider } from "./turn-detection-provider.js";
import { createSpeechService, LocalSpeechModelInUseError } from "./speech-runtime.js";

const { ensureSherpaOnnxModelMock, initializeLocalSpeechServicesMock } = vi.hoisted(() => ({
  ensureSherpaOnnxModelMock: vi.fn(async (_options: { signal?: AbortSignal }) => ""),
  initializeLocalSpeechServicesMock: vi.fn<(args: unknown) => Promise<InitializedLocalSpeech>>(),
}));

vi.mock("./providers/local/runtime.js", () => ({
  initializeLocalSpeechServices: initializeLocalSpeechServicesMock,
}));

vi.mock("./providers/local/sherpa/model-downloader.js", () => ({
  ensureSherpaOnnxModel: ensureSherpaOnnxModelMock,
  isSherpaOnnxModelInstalled: vi.fn(async () => false),
  deleteSherpaOnnxModel: vi.fn(async () => {}),
}));

function createStubStt(id: string): SpeechToTextProvider {
  return {
    id,
    createSession: vi.fn(() => {
      throw new Error("not used in this test");
    }),
  };
}

function createStubTts(id: string): TextToSpeechProvider {
  return {
    id,
    synthesizeSpeech: vi.fn(async () => {
      throw new Error("not used in this test");
    }),
  };
}

function createStubTurnDetection(id: string): TurnDetectionProvider {
  return {
    id,
    createSession: vi.fn(() => {
      throw new Error("not used in this test");
    }),
  };
}

function rejectWhenAborted(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function createSpeechConfig(providers: PaseoSpeechConfig["providers"]): PaseoSpeechConfig {
  return {
    providers,
    localModelsDir: "/tmp/missing-local-speech-models",
    sttLanguages: {
      dictation: "en",
      voice: "en",
    },
  };
}

describe("createSpeechService readiness", () => {
  beforeEach(() => {
    ensureSherpaOnnxModelMock.mockReset();
    ensureSherpaOnnxModelMock.mockResolvedValue("");
    initializeLocalSpeechServicesMock.mockReset();
  });

  it("keeps voice feature available when only dictation is enabled and ready", async () => {
    const dictationStt = createStubStt("dictation-local");

    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: null,
      sttService: null,
      ttsService: null,
      dictationSttService: dictationStt,
      localModelConfig: null,
      availability: {
        configured: false,
        modelsDir: null,
      },
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: createSpeechConfig({
        dictationStt: { provider: "local", enabled: true, explicit: true },
        voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
        voiceStt: { provider: "local", enabled: false, explicit: true },
        voiceTts: { provider: "local", enabled: false, explicit: true },
      }),
    });
    runtime.start();
    await runtime.ready;

    const readiness = runtime.getReadiness();
    expect(readiness.dictation.available).toBe(true);
    expect(readiness.realtimeVoice.reasonCode).toBe("disabled");
    expect(readiness.voiceFeature.available).toBe(true);
    expect(readiness.voiceFeature.reasonCode).toBe("ready");

    await runtime.stop();
  });

  it("keeps voice feature available when only realtime voice is enabled and ready", async () => {
    const voiceStt = createStubStt("voice-local");
    const voiceTts = createStubTts("tts-local");
    const turnDetection = createStubTurnDetection("turn-local");

    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: turnDetection,
      sttService: voiceStt,
      ttsService: voiceTts,
      dictationSttService: null,
      localModelConfig: null,
      availability: {
        configured: false,
        modelsDir: null,
      },
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: createSpeechConfig({
        dictationStt: { provider: "local", enabled: false, explicit: true },
        voiceTurnDetection: { provider: "local", enabled: true, explicit: true },
        voiceStt: { provider: "local", enabled: true, explicit: true },
        voiceTts: { provider: "local", enabled: true, explicit: true },
      }),
    });
    runtime.start();
    await runtime.ready;

    const readiness = runtime.getReadiness();
    expect(readiness.realtimeVoice.available).toBe(true);
    expect(readiness.dictation.reasonCode).toBe("disabled");
    expect(readiness.voiceFeature.available).toBe(true);
    expect(readiness.voiceFeature.reasonCode).toBe("ready");

    await runtime.stop();
  });

  it("marks realtime voice tts_unavailable with actionable discontinued message for official OpenAI TTS", async () => {
    const voiceStt = createStubStt("local");
    const turnDetection = createStubTurnDetection("local");

    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: turnDetection,
      sttService: voiceStt,
      ttsService: null,
      dictationSttService: null,
      localModelConfig: null,
      availability: {
        configured: false,
        modelsDir: null,
      },
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      openaiConfig: {
        tts: { apiKey: "sk-test", baseUrl: "https://api.openai.com/v1" },
      },
      speechConfig: createSpeechConfig({
        dictationStt: { provider: "local", enabled: false, explicit: true },
        voiceTurnDetection: { provider: "local", enabled: true, explicit: true },
        voiceStt: { provider: "local", enabled: true, explicit: true },
        voiceTts: { provider: "openai", enabled: true, explicit: true },
      }),
    });
    runtime.start();
    await runtime.ready;

    const readiness = runtime.getReadiness();
    expect(readiness.realtimeVoice.available).toBe(false);
    expect(readiness.realtimeVoice.reasonCode).toBe("tts_unavailable");
    expect(readiness.realtimeVoice.message).toContain("Jan 6, 2027");
    expect(readiness.realtimeVoice.message).toContain("OpenAI-compatible");

    await runtime.stop();
  });

  it("uses TextToSpeechProvider.id when logging effective providers", async () => {
    const voiceStt = createStubStt("local");
    const voiceTts = createStubTts("custom-plugin-tts");
    const turnDetection = createStubTurnDetection("local");
    const logLines: string[] = [];

    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: turnDetection,
      sttService: voiceStt,
      ttsService: voiceTts,
      dictationSttService: null,
      localModelConfig: null,
      availability: {
        configured: false,
        modelsDir: null,
      },
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino(
        { level: "info" },
        {
          write(chunk: string) {
            logLines.push(chunk);
          },
        },
      ),
      speechConfig: createSpeechConfig({
        dictationStt: { provider: "local", enabled: false, explicit: true },
        voiceTurnDetection: { provider: "local", enabled: true, explicit: true },
        voiceStt: { provider: "local", enabled: true, explicit: true },
        voiceTts: { provider: "openai", enabled: true, explicit: true },
      }),
    });
    runtime.start();
    await runtime.ready;

    const completionLine = logLines
      .map(
        (line) => JSON.parse(line) as { msg?: string; effectiveProviders?: { voiceTts?: string } },
      )
      .find((entry) => entry.msg === "Speech provider reconciliation completed");
    expect(completionLine?.effectiveProviders?.voiceTts).toBe("custom-plugin-tts");

    await runtime.stop();
  });

  it("aborts and joins an in-flight model download when stopped", async () => {
    let downloadSignal: AbortSignal | undefined;
    ensureSherpaOnnxModelMock.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
      downloadSignal = signal;
      return rejectWhenAborted(signal);
    });
    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: null,
      sttService: null,
      ttsService: null,
      dictationSttService: null,
      localModelConfig: {
        modelsDir: "/tmp/missing-local-speech-models",
        defaultModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      },
      availability: {
        configured: true,
        modelsDir: "/tmp/missing-local-speech-models",
      },
      cleanup: () => {},
    });

    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: createSpeechConfig({
        dictationStt: { provider: "local", enabled: true, explicit: true },
        voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
        voiceStt: { provider: "local", enabled: false, explicit: true },
        voiceTts: { provider: "local", enabled: false, explicit: true },
      }),
    });
    runtime.start();
    await runtime.ready;
    expect(ensureSherpaOnnxModelMock).toHaveBeenCalledOnce();

    await runtime.stop();

    expect(downloadSignal?.aborted).toBe(true);
  });
});

describe("createSpeechService settings changes", () => {
  const dictationOnly = createSpeechConfig({
    dictationStt: { provider: "local", enabled: true, explicit: true },
    voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
    voiceStt: { provider: "local", enabled: false, explicit: true },
    voiceTts: { provider: "local", enabled: false, explicit: true },
  });
  const nothingEnabled = createSpeechConfig({
    dictationStt: { provider: "local", enabled: false, explicit: true },
    voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
    voiceStt: { provider: "local", enabled: false, explicit: true },
    voiceTts: { provider: "local", enabled: false, explicit: true },
  });

  function localSpeech(input: {
    dictationStt: SpeechToTextProvider | null;
    defaultModelIds: LocalSpeechModelId[];
  }): InitializedLocalSpeech {
    return {
      turnDetectionService: null,
      sttService: null,
      ttsService: null,
      dictationSttService: input.dictationStt,
      localModelConfig: {
        modelsDir: "/tmp/missing-local-speech-models",
        defaultModelIds: input.defaultModelIds,
      },
      availability: { configured: true, modelsDir: "/tmp/missing-local-speech-models" },
      cleanup: () => {},
    };
  }

  beforeEach(() => {
    ensureSherpaOnnxModelMock.mockReset();
    ensureSherpaOnnxModelMock.mockResolvedValue("");
    initializeLocalSpeechServicesMock.mockReset();
  });

  it("applies new providers without a restart", async () => {
    initializeLocalSpeechServicesMock.mockResolvedValue(
      localSpeech({ dictationStt: createStubStt("dictation-local"), defaultModelIds: [] }),
    );
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;
    expect(runtime.getReadiness().dictation.available).toBe(true);

    const disabled = new Promise<void>((resolve) => {
      runtime.onReadinessChange((snapshot) => {
        if (snapshot.dictation.reasonCode === "disabled") resolve();
      });
    });
    initializeLocalSpeechServicesMock.mockResolvedValue(
      localSpeech({ dictationStt: null, defaultModelIds: [] }),
    );
    runtime.reconfigure({ speechConfig: nothingEnabled });
    await disabled;

    expect(runtime.resolveDictationStt()).toBeNull();
    await runtime.stop();
  });

  it("refuses to delete a model an enabled feature uses", async () => {
    initializeLocalSpeechServicesMock.mockResolvedValue(
      localSpeech({
        dictationStt: createStubStt("dictation-local"),
        defaultModelIds: ["parakeet-tdt-0.6b-v2-int8"],
      }),
    );
    ensureSherpaOnnxModelMock.mockImplementation(({ signal }) => rejectWhenAborted(signal));
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: dictationOnly,
    });
    runtime.start();
    await runtime.ready;

    const models = await runtime.listLocalModels();
    expect(models.filter((model) => model.inUse).map((model) => model.spec.id)).toEqual([
      "parakeet-tdt-0.6b-v2-int8",
    ]);
    await expect(runtime.deleteLocalModel("parakeet-tdt-0.6b-v2-int8")).rejects.toBeInstanceOf(
      LocalSpeechModelInUseError,
    );
    await expect(runtime.deleteLocalModel("kokoro-int8-en-v0_19")).resolves.toBeUndefined();

    await runtime.stop();
  });
});

describe("createSpeechService with ElevenLabs voice read-back", () => {
  const localVoice = createStubTts("tts-local");
  const elevenlabsProviders: PaseoSpeechConfig["providers"] = {
    dictationStt: { provider: "local", enabled: false, explicit: true },
    voiceTurnDetection: { provider: "local", enabled: true, explicit: true },
    voiceStt: { provider: "local", enabled: true, explicit: true },
    voiceTts: { provider: "elevenlabs", enabled: true, explicit: true },
  };

  async function start(elevenlabs: PaseoSpeechConfig["elevenlabs"]) {
    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: createStubTurnDetection("turn-local"),
      sttService: createStubStt("voice-local"),
      ttsService: null,
      dictationSttService: null,
      localVoiceTtsProvider: localVoice,
      localModelConfig: null,
      availability: { configured: false, modelsDir: null },
      cleanup: () => {},
    });
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: {
        ...createSpeechConfig(elevenlabsProviders),
        ...(elevenlabs && { elevenlabs }),
      },
    });
    runtime.start();
    await runtime.ready;
    return runtime;
  }

  it("reads back with ElevenLabs, the local voice behind it, when a key is set", async () => {
    const runtime = await start({
      apiKey: "xi-key",
      voiceId: "voice",
      model: "eleven_flash_v2_5",
      baseUrl: "http://127.0.0.1:9",
    });

    expect(runtime.resolveTts()).not.toBeNull();
    expect(runtime.resolveTts()).not.toBe(localVoice);
    expect(runtime.getReadiness().realtimeVoice.available).toBe(true);

    await runtime.stop();
  });

  it("reads back with the local voice when no key is set", async () => {
    const runtime = await start(undefined);

    expect(runtime.resolveTts()).toBe(localVoice);
    expect(runtime.getReadiness().realtimeVoice.available).toBe(true);

    await runtime.stop();
  });
});

describe("createSpeechService with dictation following voice mode's Scribe", () => {
  /** A local model that answers every commit with one final transcript. */
  function localModel(text: string): SpeechToTextProvider {
    return {
      id: "local",
      createSession: () => {
        const session = new EventEmitter() as EventEmitter & StreamingTranscriptionSession;
        let segment = 0;
        Object.assign(session, {
          requiredSampleRate: 16000,
          connect: async () => {},
          appendPcm16: () => {},
          clear: () => {},
          close: () => {},
          commit: () => {
            const segmentId = `local-${segment++}`;
            session.emit("committed", { segmentId, previousSegmentId: null });
            session.emit("transcript", { segmentId, transcript: text, isFinal: true });
          },
        });
        return session;
      },
    };
  }

  beforeEach(() => {
    initializeLocalSpeechServicesMock.mockReset();
  });

  it("falls back to the local model when Scribe fails, like voice mode does", async () => {
    // Nothing listens on port 1, so Scribe's socket fails at the first audio.
    const resolved = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: { ELEVENLABS_API_KEY: "xi-key", ELEVENLABS_BASE_URL: "http://127.0.0.1:1" },
      persisted: PersistedConfigSchema.parse({
        features: { voiceMode: { stt: { provider: "elevenlabs" } } },
      }),
    });
    const localDictation = localModel("heard locally");
    initializeLocalSpeechServicesMock.mockResolvedValue({
      turnDetectionService: null,
      sttService: null,
      ttsService: null,
      dictationSttService: null,
      localVoiceTtsProvider: null,
      localVoiceSttProvider: null,
      localDictationSttProvider: localDictation,
      localModelConfig: null,
      availability: { configured: true, modelsDir: "/tmp/missing-local-speech-models" },
      cleanup: () => {},
    });
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: resolved.speech,
    });
    runtime.start();
    await runtime.ready;

    const dictation = runtime.resolveDictationStt();
    expect(dictation).not.toBe(localDictation);
    const session = dictation!.createSession({ logger: pino({ level: "silent" }) });
    const finals: StreamingTranscriptionEvent[] = [];
    session.on("transcript", (event) => {
      if (event.isFinal) finals.push(event);
    });
    await session.connect();
    session.appendPcm16(Buffer.alloc(320, 1));
    session.commit();

    await vi.waitFor(() => expect(finals).toHaveLength(1), { timeout: 5_000 });
    expect(finals[0]).toMatchObject({ transcript: "heard locally", provider: "local" });
    expect(finals[0]?.fallbackReason).toBeTruthy();
    session.close();
    await runtime.stop();
  });
});
