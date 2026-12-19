import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import pino from "pino";

import { DictationStreamManager } from "./dictation-stream-manager.js";
import { loadPersistedConfig } from "../persisted-config.js";
import { resolveSpeechConfig } from "../speech/speech-config-resolver.js";
import { summarizeVoiceTurns } from "../session/voice/voice-trace-read.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
} from "../speech/speech-provider.js";
import type {
  VoiceTraceAudio,
  VoiceTraceRecord,
  VoiceTraceStore,
} from "../session/voice/voice-trace.js";

class FakeRealtimeSession extends EventEmitter implements StreamingTranscriptionSession {
  connected = false;
  appended: Buffer[] = [];
  commitCalls = 0;
  clearCalls = 0;
  closed = false;
  requiredSampleRate = 24000;

  async connect(): Promise<void> {
    this.connected = true;
  }

  appendPcm16(pcm16le: Buffer): void {
    this.appended.push(pcm16le);
  }

  commit(): void {
    this.commitCalls += 1;
  }

  clear(): void {
    this.clearCalls += 1;
  }

  close(): void {
    this.closed = true;
  }

  emitCommitted(segmentId: string): void {
    this.emit("committed", { segmentId, previousSegmentId: null });
  }

  emitTranscript(segmentId: string, transcript: string, isFinal: boolean): void {
    this.emit("transcript", { segmentId, transcript, isFinal });
  }

  emitError(message: string): void {
    this.emit("error", new Error(message));
  }
}

class FakeSttProvider implements SpeechToTextProvider {
  public readonly id = "fake";
  public lastLanguage?: string;
  public lastPrompt?: string;
  constructor(private readonly session: FakeRealtimeSession) {}
  createSession(
    params: Parameters<SpeechToTextProvider["createSession"]>[0],
  ): StreamingTranscriptionSession {
    this.lastLanguage = params.language;
    this.lastPrompt = params.prompt;
    return this.session;
  }
}

class SyncFinalSession extends FakeRealtimeSession {
  override commit(): void {
    this.commitCalls += 1;
    const segmentId = `seg-${this.commitCalls}`;
    this.emitCommitted(segmentId);
    this.emitTranscript(segmentId, `transcript ${this.commitCalls}`, true);
  }
}

const buildPcmBase64 = (sampleValue: number, sampleCount: number): string => {
  const samples = new Int16Array(sampleCount);
  samples.fill(sampleValue);
  return Buffer.from(samples.buffer).toString("base64");
};

const tick = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("DictationStreamManager (finish buffer-too-small tolerance)", () => {
  const env = {
    dictationDebug: process.env.PASEO_DICTATION_DEBUG,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    process.env.PASEO_DICTATION_DEBUG = "false";
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.PASEO_DICTATION_DEBUG = env.dictationDebug;
  });

  it("treats buffer-too-small as benign and finalizes with existing transcripts", async () => {
    const session = new FakeRealtimeSession();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (msg) => emitted.push(msg),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      finalTimeoutMs: 5000,
    });

    await manager.handleStart("d1", "audio/pcm;rate=24000;bits=16");
    await manager.handleChunk({
      dictationId: "d1",
      seq: 0,
      audioBase64: buildPcmBase64(2000, 2400),
      format: "audio/pcm;rate=24000;bits=16",
    });

    session.emitTranscript("seg-1", "hello world", true);

    await manager.handleFinish("d1", 0);
    await tick();

    session.emitError(
      "Error committing input audio buffer: buffer too small. Expected at least 100ms of audio, but buffer only has 0.00ms of audio.",
    );
    await tick();

    const final = emitted.find((msg) => msg.type === "dictation_stream_final");
    const error = emitted.find((msg) => msg.type === "dictation_stream_error");
    expect(error).toBeUndefined();
    expect((final?.payload as { text?: string } | undefined)?.text).toBe("hello world");
    expect(session.closed).toBe(true);
  });
});

describe("DictationStreamManager (provider-agnostic provider)", () => {
  function resolveDictationLanguage(params: {
    env?: NodeJS.ProcessEnv;
    persisted?: unknown;
  }): string | undefined {
    const home = mkdtempSync(path.join(tmpdir(), "stt-language-"));
    try {
      writeFileSync(path.join(home, "config.json"), JSON.stringify(params.persisted ?? {}));
      const result = resolveSpeechConfig({
        paseoHome: home,
        env: params.env ?? {},
        persisted: loadPersistedConfig(home),
      });
      return result.speech.sttLanguages.dictation;
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  async function startWithResolvedDictationLanguage(params: {
    env?: NodeJS.ProcessEnv;
    persisted?: unknown;
  }): Promise<FakeSttProvider> {
    const session = new FakeRealtimeSession();
    const sttProvider = new FakeSttProvider(session);
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: () => {},
      sessionId: "s1",
      stt: sttProvider,
      language: resolveDictationLanguage(params),
    });

    await manager.handleStart("d-lang", "audio/pcm;rate=24000;bits=16");
    return sttProvider;
  }

  it("lets the provider detect the language when dictation language is unset", async () => {
    const sttProvider = await startWithResolvedDictationLanguage({});

    expect(sttProvider.lastLanguage).toBeUndefined();
  });

  it("uses PASEO_DICTATION_LANGUAGE when set", async () => {
    const sttProvider = await startWithResolvedDictationLanguage({
      env: {
        PASEO_DICTATION_LANGUAGE: "pt",
      } as NodeJS.ProcessEnv,
    });

    expect(sttProvider.lastLanguage).toBe("pt");
  });

  it("treats empty PASEO_DICTATION_LANGUAGE as unset", async () => {
    const sttProvider = await startWithResolvedDictationLanguage({
      env: {
        PASEO_DICTATION_LANGUAGE: "  ",
      } as NodeJS.ProcessEnv,
    });

    expect(sttProvider.lastLanguage).toBeUndefined();
  });

  it("uses settings dictation STT language when env var is unset", async () => {
    const sttProvider = await startWithResolvedDictationLanguage({
      persisted: {
        features: {
          dictation: {
            stt: {
              language: "fr",
            },
          },
        },
      },
    });

    expect(sttProvider.lastLanguage).toBe("fr");
  });

  it("uses env dictation language over settings dictation STT language", async () => {
    const sttProvider = await startWithResolvedDictationLanguage({
      env: {
        PASEO_DICTATION_LANGUAGE: "pt",
      } as NodeJS.ProcessEnv,
      persisted: {
        features: {
          dictation: {
            stt: {
              language: "fr",
            },
          },
        },
      },
    });

    expect(sttProvider.lastLanguage).toBe("pt");
  });

  it("does not require OPENAI_API_KEY", async () => {
    const original = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;

    try {
      const session = new FakeRealtimeSession();
      const emitted: Array<{ type: string; payload: unknown }> = [];
      const manager = new DictationStreamManager({
        logger: pino({ level: "silent" }),
        emit: (msg) => emitted.push(msg),
        sessionId: "s1",
        stt: new FakeSttProvider(session),
      });

      await manager.handleStart("d-local", "audio/pcm;rate=16000;bits=16");

      expect(session.connected).toBe(true);
      expect(emitted.find((msg) => msg.type === "dictation_stream_error")).toBeUndefined();
    } finally {
      if (original !== undefined) {
        process.env.OPENAI_API_KEY = original;
      } else {
        delete process.env.OPENAI_API_KEY;
      }
    }
  });

  it("auto-commits while streaming and assembles final transcript in segment order", async () => {
    const originalDebug = process.env.PASEO_DICTATION_DEBUG;
    process.env.PASEO_DICTATION_DEBUG = "false";

    try {
      const session = new FakeRealtimeSession();
      const emitted: Array<{ type: string; payload: unknown }> = [];
      const manager = new DictationStreamManager({
        logger: pino({ level: "silent" }),
        emit: (msg) => emitted.push(msg),
        sessionId: "s1",
        stt: new FakeSttProvider(session),
        autoCommitSeconds: 1,
      });

      await manager.handleStart("d-segmented", "audio/pcm;rate=24000;bits=16");

      await manager.handleChunk({
        dictationId: "d-segmented",
        seq: 0,
        audioBase64: buildPcmBase64(2000, 24000),
        format: "audio/pcm;rate=24000;bits=16",
      });
      expect(session.commitCalls).toBe(1);

      session.emitCommitted("seg-1");
      session.emitTranscript("seg-1", "hello", true);

      await manager.handleChunk({
        dictationId: "d-segmented",
        seq: 1,
        audioBase64: buildPcmBase64(2000, 12000),
        format: "audio/pcm;rate=24000;bits=16",
      });

      await manager.handleFinish("d-segmented", 1);
      expect(session.commitCalls).toBe(2);

      session.emitCommitted("seg-2");
      session.emitTranscript("seg-2", "world", true);
      await tick();

      const final = emitted.find((msg) => msg.type === "dictation_stream_final");
      expect((final?.payload as { text?: string } | undefined)?.text).toBe("hello world");
    } finally {
      if (originalDebug === undefined) {
        delete process.env.PASEO_DICTATION_DEBUG;
      } else {
        process.env.PASEO_DICTATION_DEBUG = originalDebug;
      }
    }
  });

  it("waits for an in-flight auto-commit before finalizing", async () => {
    const session = new FakeRealtimeSession();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      autoCommitSeconds: 1,
    });

    await manager.handleStart("d-delayed-auto-commit", "audio/pcm;rate=24000;bits=16");
    await manager.handleChunk({
      dictationId: "d-delayed-auto-commit",
      seq: 0,
      audioBase64: buildPcmBase64(2000, 24000),
      format: "audio/pcm;rate=24000;bits=16",
    });
    expect(session.commitCalls).toBe(1);

    await manager.handleFinish("d-delayed-auto-commit", 0);
    await tick();

    expect(emitted.find((message) => message.type === "dictation_stream_final")).toBeUndefined();
    expect(session.closed).toBe(false);

    session.emitCommitted("seg-tail");
    session.emitTranscript("seg-tail", "the final words", true);
    await tick();

    const final = emitted.find((message) => message.type === "dictation_stream_final");
    expect((final?.payload as { text?: string } | undefined)?.text).toBe("the final words");
    expect(session.closed).toBe(true);
  });

  it("commits tail audio appended while an auto-commit is in flight", async () => {
    const session = new FakeRealtimeSession();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      autoCommitSeconds: 1,
    });

    await manager.handleStart("d-tail-during-commit", "audio/pcm;rate=24000;bits=16");
    await manager.handleChunk({
      dictationId: "d-tail-during-commit",
      seq: 0,
      audioBase64: buildPcmBase64(2000, 24000),
      format: "audio/pcm;rate=24000;bits=16",
    });
    await manager.handleChunk({
      dictationId: "d-tail-during-commit",
      seq: 1,
      audioBase64: buildPcmBase64(2000, 2400),
      format: "audio/pcm;rate=24000;bits=16",
    });

    session.emitCommitted("seg-first");
    session.emitTranscript("seg-first", "the beginning", true);
    await manager.handleFinish("d-tail-during-commit", 1);

    expect(session.commitCalls).toBe(2);

    session.emitCommitted("seg-tail");
    session.emitTranscript("seg-tail", "the final words", true);
    await tick();

    const final = emitted.find((message) => message.type === "dictation_stream_final");
    expect((final?.payload as { text?: string } | undefined)?.text).toBe(
      "the beginning the final words",
    );
  });

  it("does not wait for an abandoned partial after clearing mid-stream silence", async () => {
    const session = new FakeRealtimeSession();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      autoCommitSeconds: 1,
    });

    await manager.handleStart("d-cleared-partial", "audio/pcm;rate=24000;bits=16");
    await manager.handleChunk({
      dictationId: "d-cleared-partial",
      seq: 0,
      audioBase64: buildPcmBase64(2000, 24000),
      format: "audio/pcm;rate=24000;bits=16",
    });
    session.emitCommitted("seg-first");
    session.emitTranscript("seg-first", "the beginning", true);

    session.emitTranscript("seg-abandoned", "quiet partial", false);
    await manager.handleChunk({
      dictationId: "d-cleared-partial",
      seq: 1,
      audioBase64: buildPcmBase64(0, 24000),
      format: "audio/pcm;rate=24000;bits=16",
    });
    expect(session.clearCalls).toBe(1);

    await manager.handleChunk({
      dictationId: "d-cleared-partial",
      seq: 2,
      audioBase64: buildPcmBase64(2000, 2400),
      format: "audio/pcm;rate=24000;bits=16",
    });
    await manager.handleFinish("d-cleared-partial", 2);
    session.emitCommitted("seg-final");
    session.emitTranscript("seg-final", "the final words", true);
    await tick();

    const final = emitted.find((message) => message.type === "dictation_stream_final");
    expect((final?.payload as { text?: string } | undefined)?.text).toBe(
      "the beginning the final words",
    );
    expect(session.closed).toBe(true);
  });

  it("adapts finish timeout based on pending committed segments", async () => {
    const session = new FakeRealtimeSession();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (msg) => emitted.push(msg),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      finalTimeoutMs: 5000,
    });

    await manager.handleStart("d-timeout", "audio/pcm;rate=24000;bits=16");
    await manager.handleChunk({
      dictationId: "d-timeout",
      seq: 0,
      audioBase64: buildPcmBase64(2000, 2400),
      format: "audio/pcm;rate=24000;bits=16",
    });

    // Simulate a committed segment whose final transcript is still pending.
    session.emitCommitted("seg-pending");

    await manager.handleFinish("d-timeout", 0);

    const finishAccepted = emitted.find((msg) => msg.type === "dictation_stream_finish_accepted");
    expect(finishAccepted).toBeDefined();
    expect(
      (finishAccepted?.payload as { timeoutMs?: number } | undefined)?.timeoutMs,
    ).toBeGreaterThan(5000);
  });

  it("does not extend the finish timeout for abandoned non-final transcripts", async () => {
    const session = new FakeRealtimeSession();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (msg) => emitted.push(msg),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      finalTimeoutMs: 5000,
    });

    await manager.handleStart("d-uncommitted-timeout", "audio/pcm;rate=24000;bits=16");
    await manager.handleChunk({
      dictationId: "d-uncommitted-timeout",
      seq: 0,
      audioBase64: buildPcmBase64(2000, 2400),
      format: "audio/pcm;rate=24000;bits=16",
    });

    session.emitCommitted("seg-1");
    session.emitTranscript("seg-1", "hello", true);
    session.emitTranscript("seg-dangling", "hel", false);

    await manager.handleFinish("d-uncommitted-timeout", 0);

    const finishAccepted = emitted.find((msg) => msg.type === "dictation_stream_finish_accepted");
    expect(finishAccepted).toBeDefined();
    expect((finishAccepted?.payload as { timeoutMs?: number } | undefined)?.timeoutMs).toBe(20_000);
  });

  it("drops dangling uncommitted non-final transcripts when finishing after silence tail clear", async () => {
    vi.useFakeTimers();
    const previousDebug = process.env.PASEO_DICTATION_DEBUG;
    process.env.PASEO_DICTATION_DEBUG = "false";
    try {
      const session = new FakeRealtimeSession();
      const emitted: Array<{ type: string; payload: unknown }> = [];
      const manager = new DictationStreamManager({
        logger: pino({ level: "silent" }),
        emit: (msg) => emitted.push(msg),
        sessionId: "s1",
        stt: new FakeSttProvider(session),
        finalTimeoutMs: 5000,
        autoCommitSeconds: 1,
      });

      await manager.handleStart("d-clear-tail", "audio/pcm;rate=24000;bits=16");
      await manager.handleChunk({
        dictationId: "d-clear-tail",
        seq: 0,
        audioBase64: buildPcmBase64(2000, 24000),
        format: "audio/pcm;rate=24000;bits=16",
      });

      session.emitCommitted("seg-1");
      session.emitTranscript("seg-1", "hello", true);

      await manager.handleChunk({
        dictationId: "d-clear-tail",
        seq: 1,
        audioBase64: buildPcmBase64(0, 2400),
        format: "audio/pcm;rate=24000;bits=16",
      });
      session.emitTranscript("seg-dangling", "", false);

      await manager.handleFinish("d-clear-tail", 1);
      await tick();
      await vi.advanceTimersByTimeAsync(5_100);
      await tick();

      const final = emitted.find((msg) => msg.type === "dictation_stream_final");
      const error = emitted.find((msg) => msg.type === "dictation_stream_error");
      expect(session.clearCalls).toBeGreaterThan(0);
      expect(error).toBeUndefined();
      expect((final?.payload as { text?: string } | undefined)?.text).toBe("hello");
    } finally {
      process.env.PASEO_DICTATION_DEBUG = previousDebug;
      vi.useRealTimers();
    }
  });

  it("emits one final transcript when synchronous STT events re-enter finalization", async () => {
    const session = new SyncFinalSession();
    const idle = Promise.withResolvers<void>();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (msg) => emitted.push(msg),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      onIdle: idle.resolve,
      autoCommitSeconds: 0,
    });

    await manager.handleStart("d-sync-final", "audio/pcm;rate=24000;bits=16");
    await manager.handleChunk({
      dictationId: "d-sync-final",
      seq: 0,
      audioBase64: buildPcmBase64(2000, 2400),
      format: "audio/pcm;rate=24000;bits=16",
    });

    await manager.handleFinish("d-sync-final", 0);
    await idle.promise;

    const finals = emitted.filter((msg) => msg.type === "dictation_stream_final");
    expect(finals).toHaveLength(1);
    expect((finals[0]?.payload as { text?: string } | undefined)?.text).toBe("transcript 1");
  });
});

it("cancellation during STT bootstrap closes the producer and never acknowledges a late connection", async () => {
  let connected!: () => void;
  const gate = new Promise<void>((resolve) => {
    connected = resolve;
  });
  class ConnectingSession extends FakeRealtimeSession {
    override async connect(): Promise<void> {
      await gate;
    }
  }
  const session = new ConnectingSession();
  const messages: Array<{ type: string }> = [];
  const manager = new DictationStreamManager({
    logger: pino({ level: "silent" }),
    emit: (message) => messages.push(message),
    sessionId: "cancel-bootstrap",
    stt: new FakeSttProvider(session),
  });
  const starting = manager.handleStart("dictation", "audio/pcm;rate=24000;bits=16");
  manager.handleCancel("dictation");
  expect(session.closed).toBe(true);
  connected();
  await starting;
  expect(messages).toEqual([]);
  manager.cleanupAll();
});

it("closes every dictation stream when one provider cleanup fails", async () => {
  class FailingCloseSession extends FakeRealtimeSession {
    override close(): void {
      super.close();
      throw new Error("provider cleanup failed");
    }
  }
  const first = new FailingCloseSession();
  const second = new FakeRealtimeSession();
  const sessions = [first, second];
  const manager = new DictationStreamManager({
    logger: pino({ level: "silent" }),
    sessionId: "cleanup-failure",
    emit: () => {},
    stt: { id: "controlled", createSession: () => sessions.shift()! },
  });
  await manager.handleStart("first", "audio/pcm;rate=24000;bits=16");
  await manager.handleStart("second", "audio/pcm;rate=24000;bits=16");
  expect(() => manager.cleanupAll()).toThrow();
  expect(first.closed).toBe(true);
  expect(second.closed).toBe(true);
  expect(manager.hasDemand).toBe(false);
});

describe("DictationStreamManager (a long dictation never ends empty without a word)", () => {
  const FORMAT = "audio/pcm;rate=24000;bits=16";

  function setup() {
    const session = new FakeRealtimeSession();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const records: VoiceTraceRecord[] = [];
    const saved: VoiceTraceAudio[] = [];
    const trace: VoiceTraceStore = {
      append: (record) => records.push(record),
      audioEnabled: () => true,
      saveTurnAudio: (audio) => {
        saved.push(audio);
        return `${audio.turn}.wav`;
      },
    };
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (msg) => emitted.push(msg),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      autoCommitSeconds: 1,
      trace,
    });
    return { session, emitted, records, saved, manager };
  }

  async function sendSeconds(
    manager: DictationStreamManager,
    dictationId: string,
    sample: number,
    seconds: number,
  ): Promise<void> {
    for (let seq = 0; seq < seconds; seq += 1) {
      await manager.handleChunk({
        dictationId,
        seq,
        audioBase64: buildPcmBase64(sample, 24000),
        format: FORMAT,
      });
    }
  }

  // Before: every 1 s segment under the silence peak was cleared, nothing was committed, and the
  // dictation ended with text "" and no error, so the app showed nothing and kept nothing.
  it("a dictation the mic heard only as silence fails and says so", async () => {
    const { emitted, records, saved, manager } = setup();
    await manager.handleStart("d-quiet", FORMAT, { agentId: "agent-1" });
    await sendSeconds(manager, "d-quiet", 200, 3);
    await manager.handleFinish("d-quiet", 2);
    await tick();

    expect(emitted.find((msg) => msg.type === "dictation_stream_final")).toBeUndefined();
    const error = emitted.find((msg) => msg.type === "dictation_stream_error");
    expect(error?.payload).toEqual(
      expect.objectContaining({
        error: "The mic sent only silence for 3 s. Check the mic or headset.",
        retryable: true,
      }),
    );
    expect(records.filter((record) => record.event === "dictation.silence_cleared")).toHaveLength(
      3,
    );
    const lost = records.find((record) => record.event === "turn.lost");
    expect(lost).toEqual(
      expect.objectContaining({ agentId: "agent-1", audioMs: 3000, audio: "d-quiet.wav" }),
    );
    expect(saved).toHaveLength(1);
  });

  // Before: segments came back as "" and the dictation ended with text "" and no error.
  it("a dictation whose speech-to-text gave no words fails and says so", async () => {
    const { session, emitted, manager } = setup();
    await manager.handleStart("d-wordless", FORMAT);
    await sendSeconds(manager, "d-wordless", 2000, 2);
    session.emitCommitted("seg-1");
    session.emitTranscript("seg-1", "", true);
    session.emitCommitted("seg-2");
    session.emitTranscript("seg-2", "", true);
    await manager.handleFinish("d-wordless", 1);
    await tick();

    expect(emitted.find((msg) => msg.type === "dictation_stream_final")).toBeUndefined();
    expect(emitted.find((msg) => msg.type === "dictation_stream_error")?.payload).toEqual(
      expect.objectContaining({ error: "Speech-to-text heard no words in 2 s of audio." }),
    );
  });

  it("a short empty dictation still ends quietly with no text", async () => {
    const { emitted, manager } = setup();
    await manager.handleStart("d-short", FORMAT);
    await manager.handleChunk({
      dictationId: "d-short",
      seq: 0,
      audioBase64: buildPcmBase64(200, 12000),
      format: FORMAT,
    });
    await manager.handleFinish("d-short", 0);
    await tick();

    expect(emitted.find((msg) => msg.type === "dictation_stream_error")).toBeUndefined();
    expect(emitted.find((msg) => msg.type === "dictation_stream_final")?.payload).toEqual(
      expect.objectContaining({ text: "" }),
    );
  });

  it("writes the dictation to the voice trace under its agent, with its audio", async () => {
    const { session, records, manager } = setup();
    await manager.handleStart("d-traced", FORMAT, { agentId: "agent-1" });
    await sendSeconds(manager, "d-traced", 2000, 2);
    session.emitCommitted("seg-1");
    session.emitTranscript("seg-1", "hello", true);
    session.emitCommitted("seg-2");
    session.emitTranscript("seg-2", "world", true);
    await manager.handleFinish("d-traced", 1);
    await tick();

    expect(records.map((record) => record.event)).toEqual(
      expect.arrayContaining(["dictation.start", "dictation.segment", "stt.final"]),
    );
    expect(records.every((record) => record.agentId === "agent-1")).toBe(true);
    expect(records.find((record) => record.event === "stt.final")).toEqual(
      expect.objectContaining({ text: "hello world", audioMs: 2000, audio: "d-traced.wav" }),
    );
    // `paseo voice trace` shows the whole dictation as one row.
    expect(summarizeVoiceTurns(records)).toEqual([
      expect.objectContaining({ text: "hello world", speechMs: 2000, outcome: "dictation" }),
    ]);
  });

  it("traces a segment the local model heard after a cloud failure, and the provider of the final", async () => {
    const { session, records, manager } = setup();
    await manager.handleStart("d-fallback", FORMAT, { agentId: "agent-1" });
    await sendSeconds(manager, "d-fallback", 2000, 2);
    session.emitCommitted("seg-1");
    session.emit("transcript", {
      segmentId: "seg-1",
      transcript: "hello",
      isFinal: true,
      provider: "local",
      fallbackReason: "timeout: no committed_transcript",
    });
    session.emitCommitted("seg-2");
    session.emitTranscript("seg-2", "world", true);
    await manager.handleFinish("d-fallback", 1);
    await tick();

    expect(records.find((record) => record.event === "stt.fallback")).toEqual(
      expect.objectContaining({ reason: "timeout: no committed_transcript" }),
    );
    expect(records.find((record) => record.event === "stt.final")).toEqual(
      expect.objectContaining({ text: "hello world", provider: "local" }),
    );
  });

  // App ids share their start for days: two dictations once showed as one row in the trace.
  it("shows each app dictation as its own row in the trace", async () => {
    const { records, manager } = setup();
    for (const id of ["msg_1796908689938_2fkmou608", "msg_1796908722930_b209oc2p6"]) {
      await manager.handleStart(id, FORMAT, { agentId: "agent-1" });
      await sendSeconds(manager, id, 200, 3);
      await manager.handleFinish(id, 2);
      await tick();
    }

    expect(summarizeVoiceTurns(records).map((row) => row.turn)).toEqual(["fkmou608", "209oc2p6"]);
  });
});

describe("DictationStreamManager (word cleanup)", () => {
  const FORMAT = "audio/pcm;rate=24000;bits=16";

  function setup(clean: (text: string) => Promise<string>, budgetMs = 1000) {
    const session = new FakeRealtimeSession();
    const emitted: Array<{ type: string; payload: unknown }> = [];
    const cleaned: Array<{ text: string; agentId: string | null }> = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (msg) => emitted.push(msg),
      sessionId: "s1",
      stt: new FakeSttProvider(session),
      autoCommitSeconds: 1,
      finalTimeoutMs: 50,
      cleanup: {
        clean: (text, agentId) => {
          cleaned.push({ text, agentId });
          return clean(text);
        },
        budgetMs: () => budgetMs,
      },
    });
    return { session, emitted, cleaned, manager };
  }

  /** One second of talk whose transcript is in before the finish. */
  async function dictate(
    { session, manager }: ReturnType<typeof setup>,
    transcript: string,
  ): Promise<void> {
    await manager.handleStart("d-clean", FORMAT, { agentId: "agent-1" });
    await manager.handleChunk({
      dictationId: "d-clean",
      seq: 0,
      audioBase64: buildPcmBase64(2000, 24000),
      format: FORMAT,
    });
    session.emitCommitted("seg-1");
    session.emitTranscript("seg-1", transcript, true);
    await manager.handleFinish("d-clean", 0);
  }

  function finalPayload(emitted: Array<{ type: string; payload: unknown }>): unknown {
    return emitted.find((msg) => msg.type === "dictation_stream_final")?.payload;
  }

  it("the app gets the cleaned words, and the finish wait includes the cleanup time", async () => {
    const run = setup(async () => "Fix the signup bug.");
    await dictate(run, "um fix the login bug no wait the signup bug");

    await vi.waitFor(() =>
      expect(finalPayload(run.emitted)).toEqual(
        expect.objectContaining({ text: "Fix the signup bug." }),
      ),
    );
    expect(run.cleaned).toEqual([
      { text: "um fix the login bug no wait the signup bug", agentId: "agent-1" },
    ]);
    expect(
      run.emitted.find((msg) => msg.type === "dictation_stream_finish_accepted")?.payload,
    ).toEqual(expect.objectContaining({ timeoutMs: 1050 }));
  });

  // Every transcript is in once cleanup starts, so the wait for transcripts must not end the
  // dictation with an error while cleanup runs.
  it("a cleanup slower than the transcript wait still ends with the cleaned words", async () => {
    vi.useFakeTimers();
    try {
      const cleaned = Promise.withResolvers<string>();
      const run = setup(() => cleaned.promise, 0);
      await dictate(run, "run the tests");
      await vi.waitFor(() => expect(run.cleaned).toHaveLength(1));

      // The 50 ms transcript wait passes while cleanup still runs.
      await vi.advanceTimersByTimeAsync(500);
      cleaned.resolve("Run the tests.");

      await vi.waitFor(() =>
        expect(finalPayload(run.emitted)).toEqual(
          expect.objectContaining({ text: "Run the tests." }),
        ),
      );
      expect(run.emitted.find((msg) => msg.type === "dictation_stream_error")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("DictationStreamManager (transcription prompt)", () => {
  const originalPromptEnv = process.env.PASEO_DICTATION_TRANSCRIPTION_PROMPT;

  afterEach(() => {
    if (originalPromptEnv === undefined) {
      delete process.env.PASEO_DICTATION_TRANSCRIPTION_PROMPT;
    } else {
      process.env.PASEO_DICTATION_TRANSCRIPTION_PROMPT = originalPromptEnv;
    }
  });

  const startDictation = async (
    options: { language?: string } = {},
  ): Promise<{ provider: FakeSttProvider; manager: DictationStreamManager }> => {
    const session = new FakeRealtimeSession();
    const provider = new FakeSttProvider(session);
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: () => {},
      sessionId: "prompt",
      stt: provider,
      ...(options.language ? { language: options.language } : {}),
    });
    await manager.handleStart("d1", "audio/pcm;rate=24000;bits=16");
    manager.cleanupAll();
    return { provider, manager };
  };

  it("sends no prompt by default", async () => {
    delete process.env.PASEO_DICTATION_TRANSCRIPTION_PROMPT;
    const { provider } = await startDictation();
    expect(provider.lastPrompt).toBeUndefined();
  });

  it("sends no prompt for non-English dictation by default", async () => {
    delete process.env.PASEO_DICTATION_TRANSCRIPTION_PROMPT;
    const { provider } = await startDictation({ language: "zh" });
    expect(provider.lastLanguage).toBe("zh");
    expect(provider.lastPrompt).toBeUndefined();
  });

  it("passes an explicit prompt override through", async () => {
    process.env.PASEO_DICTATION_TRANSCRIPTION_PROMPT =
      "  Vocabulary: Paseo, Dokploy, Kubernetes.  ";
    const { provider } = await startDictation();
    expect(provider.lastPrompt).toBe("Vocabulary: Paseo, Dokploy, Kubernetes.");
  });

  it.each(["", "   "])("treats a blank override (%j) as no prompt", async (value) => {
    process.env.PASEO_DICTATION_TRANSCRIPTION_PROMPT = value;
    const { provider } = await startDictation();
    expect(provider.lastPrompt).toBeUndefined();
  });
});
