import {
  assert as assertProperty,
  asyncModelRun,
  asyncProperty,
  commands,
  constant,
  type AsyncCommand,
} from "fast-check";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import pino from "pino";

import type {
  SpeechToTextProvider,
  StreamingTranscriptionCommittedEvent,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../../speech/turn-detection-provider.js";
import {
  createVoiceTurnController,
  type VoiceFinalTranscript,
  type VoiceLostTurn,
} from "./voice-turn-controller.js";

class FakeTurnDetectionSession extends EventEmitter implements TurnDetectionSession {
  public readonly requiredSampleRate = 16000;
  public readonly appendedChunks: Buffer[] = [];

  async connect(): Promise<void> {}

  appendPcm16(chunk: Buffer): void {
    this.appendedChunks.push(chunk);
  }

  flush(): void {}
  reset(): void {}
  close(): void {}
}

class FakeSttSession extends EventEmitter implements StreamingTranscriptionSession {
  public readonly requiredSampleRate: number;
  public readonly appendedChunks: Buffer[] = [];
  public connectCount = 0;
  public closeCount = 0;
  public commitCount = 0;

  constructor(requiredSampleRate = 16000) {
    super();
    this.requiredSampleRate = requiredSampleRate;
  }

  async connect(): Promise<void> {
    this.connectCount += 1;
  }

  appendPcm16(chunk: Buffer): void {
    this.appendedChunks.push(chunk);
  }

  commit(): void {
    this.commitCount += 1;
  }

  clear(): void {}

  close(): void {
    this.closeCount += 1;
  }

  emitTranscript(event: StreamingTranscriptionEvent): void {
    this.emit("transcript", event);
  }

  emitCommitted(event: StreamingTranscriptionCommittedEvent): void {
    this.emit("committed", event);
  }

  emitError(error: unknown): void {
    this.emit("error", error);
  }
}

function createFakeTurnDetectionProvider(session: FakeTurnDetectionSession): TurnDetectionProvider {
  return {
    id: "local",
    createSession() {
      return session;
    },
  };
}

function createFakeSttProvider(
  sessions: FakeSttSession[],
  captureLanguage?: (language: string | undefined) => void,
): SpeechToTextProvider {
  return {
    id: "local",
    createSession(params) {
      captureLanguage?.(params.language);
      const session = new FakeSttSession();
      sessions.push(session);
      return session;
    },
  };
}

/** Lets the controller's serial queue run, including turns delivered one after another. */
async function settleSerialQueue(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await Promise.resolve();
  }
}

function createControllerHarness(options?: { sttLanguage?: string; captureAudio?: boolean }) {
  const detector = new FakeTurnDetectionSession();
  const sttSessions: FakeSttSession[] = [];
  let lastSttLanguage: string | undefined;
  const stt = createFakeSttProvider(sttSessions, (language) => {
    lastSttLanguage = language;
  });
  const onSpeechStarted = vi.fn(async (_input: { turnId: string }) => {});
  const onSpeechStopped = vi.fn(async (_input: { turnId: string; speechMs: number }) => {});
  const onPartialTranscript = vi.fn(
    async (_input: { segmentId: string; transcript: string }) => {},
  );
  const onFinalTranscript = vi.fn(async (_input: VoiceFinalTranscript) => {});
  const onSmartEndVerdict = vi.fn();
  const onError = vi.fn();
  const onTurnLost = vi.fn((_input: VoiceLostTurn) => {});
  const onNoText = vi.fn((_input: { turnId: string; speechMs: number }) => {});

  const controller = createVoiceTurnController({
    logger: pino({ level: "silent" }),
    turnDetection: createFakeTurnDetectionProvider(detector),
    stt,
    sttLanguage: options?.sttLanguage,
    captureAudio: () => options?.captureAudio === true,
    callbacks: {
      onSpeechStarted,
      onSpeechStopped,
      onPartialTranscript,
      onFinalTranscript,
      onSmartEndVerdict,
      onError,
      onTurnLost,
      onNoText,
    },
  });

  return {
    controller,
    detector,
    sttSessions,
    getLastSttLanguage: () => lastSttLanguage,
    onSpeechStarted,
    onSpeechStopped,
    onPartialTranscript,
    onFinalTranscript,
    onSmartEndVerdict,
    onError,
    onTurnLost,
    onNoText,
  };
}

interface SpokenSoFar {
  talking: boolean;
  /** Turns he finished saying; turn N says "turn N". */
  said: number;
  committed: number;
  /** Committed turns whose text has not come yet. */
  waiting: number[];
}

type VoiceHarness = ReturnType<typeof createControllerHarness>;
type VoiceStep = AsyncCommand<SpokenSoFar, VoiceHarness>;

function voiceStep(
  name: string,
  check: (model: SpokenSoFar) => boolean,
  act: (model: SpokenSoFar, harness: VoiceHarness) => void,
): VoiceStep {
  return {
    check,
    toString: () => name,
    run: async (model, harness) => {
      act(model, harness);
      await settleSerialQueue();
    },
  };
}

const segmentOf = (turn: number) => `segment-${turn}`;

const startsTalking = voiceStep(
  "talks",
  (model) => !model.talking,
  (model, harness) => {
    model.talking = true;
    harness.detector.emit("speech_started");
  },
);
const liveText = voiceStep(
  "live text",
  (model) => model.talking,
  (model, harness) => {
    harness.sttSessions[0].emitTranscript({
      segmentId: segmentOf(model.said + 1),
      transcript: `turn ${model.said + 1}`,
      isFinal: false,
    });
  },
);
const stopsTalking = voiceStep(
  "stops",
  (model) => model.talking,
  (model, harness) => {
    model.talking = false;
    model.said += 1;
    harness.detector.emit("speech_stopped");
  },
);
const turnCommitted = voiceStep(
  "turn cut",
  (model) => model.committed < model.said,
  (model, harness) => {
    const turn = ++model.committed;
    model.waiting.push(turn);
    harness.sttSessions[0].emitCommitted({
      segmentId: segmentOf(turn),
      previousSegmentId: turn === 1 ? null : segmentOf(turn - 1),
    });
  },
);
const textComes = (name: string, take: (waiting: number[]) => number | undefined) =>
  voiceStep(
    name,
    (model) => model.waiting.length > 0,
    (model, harness) => {
      const turn = take(model.waiting);
      if (turn === undefined) return;
      harness.sttSessions[0].emitTranscript({
        segmentId: segmentOf(turn),
        transcript: `turn ${turn}`,
        isFinal: true,
      });
    },
  );
const oldestTextComes = textComes("oldest text", (waiting) => waiting.shift());
const newestTextComes = textComes("newest text", (waiting) => waiting.pop());

it("rule: all I say reaches the agent once and in order, also when I talk again before the text of the last part is there", async () => {
  const steps = [
    startsTalking,
    liveText,
    stopsTalking,
    turnCommitted,
    oldestTextComes,
    newestTextComes,
  ];
  await assertProperty(
    asyncProperty(
      commands(
        steps.map((step) => constant(step)),
        { size: "+1" },
      ),
      async (talk) => {
        const harness = createControllerHarness();
        await harness.controller.start();
        const model: SpokenSoFar = { talking: false, said: 0, committed: 0, waiting: [] };
        try {
          await asyncModelRun(() => ({ model, real: harness }), talk);
          // Every text that is still on its way comes in the end.
          if (model.talking) await stopsTalking.run(model, harness);
          while (model.committed < model.said) await turnCommitted.run(model, harness);
          while (model.waiting.length > 0) await oldestTextComes.run(model, harness);

          expect(harness.onFinalTranscript.mock.calls.map(([heard]) => heard.transcript)).toEqual(
            Array.from({ length: model.said }, (_, index) => `turn ${index + 1}`),
          );
          expect(harness.onTurnLost).not.toHaveBeenCalled();
        } finally {
          await harness.controller.stop();
        }
      },
    ),
  );
});

describe("voice turn controller", () => {
  it("passes configured language to streaming STT", async () => {
    const harness = createControllerHarness({ sttLanguage: "pt" });

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();

    expect(harness.getLastSttLanguage()).toBe("pt");
  });

  it("forwards audio to the detector and streaming STT without submitting buffered utterances", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    await harness.controller.appendClientChunk({
      audioBase64: Buffer.from([1, 2, 3, 4]).toString("base64"),
      format: "audio/pcm;rate=16000;bits=16",
    });
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    await harness.controller.appendClientChunk({
      audioBase64: Buffer.from([5, 6, 7, 8]).toString("base64"),
      format: "audio/pcm;rate=16000;bits=16",
    });
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();

    expect(harness.detector.appendedChunks).toEqual([
      Buffer.from([1, 2, 3, 4]),
      Buffer.from([5, 6, 7, 8]),
    ]);
    expect(harness.sttSessions[0]?.appendedChunks).toEqual([
      Buffer.from([1, 2, 3, 4]),
      Buffer.from([5, 6, 7, 8]),
    ]);
    expect(harness.onSpeechStarted).toHaveBeenCalledTimes(1);
    expect(harness.onSpeechStopped).toHaveBeenCalledTimes(1);
    expect(harness.onFinalTranscript).not.toHaveBeenCalled();
    expect(harness.onError).not.toHaveBeenCalled();
  });

  it("keeps only a short pre-roll of listening audio, so a sound the VAD rejected never joins the next turn", async () => {
    const harness = createControllerHarness();
    const chunk100Ms = (fill: number) => Buffer.alloc(3200, fill); // 100 ms at 16 kHz, 16-bit
    const append = (pcm: Buffer) =>
      harness.controller.appendClientChunk({
        audioBase64: pcm.toString("base64"),
        format: "audio/pcm;rate=16000;bits=16",
      });

    await harness.controller.start();
    // A lone short word the VAD never confirmed, then two seconds of silence.
    await append(chunk100Ms(7));
    for (let i = 0; i < 20; i += 1) await append(chunk100Ms(0));
    expect(harness.sttSessions[0]?.appendedChunks).toEqual([]);

    harness.detector.emit("speech_started");
    await settleSerialQueue();
    await append(chunk100Ms(9));

    const sent = harness.sttSessions[0]?.appendedChunks ?? [];
    expect(sent.some((pcm) => pcm[0] === 7)).toBe(false);
    // The 1.5 s before the confirmed start still reaches STT, so the first syllable is kept.
    expect(sent.filter((pcm) => pcm[0] === 0)).toHaveLength(15);
    expect(sent.at(-1)?.[0]).toBe(9);
  });

  it("does not barge in on silence-only chunks", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    await harness.controller.appendClientChunk({
      audioBase64: Buffer.from([0, 0, 0, 0]).toString("base64"),
      format: "audio/pcm;rate=16000;bits=16",
    });
    await harness.controller.appendClientChunk({
      audioBase64: Buffer.from([0, 0, 0, 0]).toString("base64"),
      format: "audio/pcm;rate=16000;bits=16",
    });
    await settleSerialQueue();

    expect(harness.detector.appendedChunks).toEqual([
      Buffer.from([0, 0, 0, 0]),
      Buffer.from([0, 0, 0, 0]),
    ]);
    expect(harness.onSpeechStarted).not.toHaveBeenCalled();
    expect(harness.onSpeechStopped).not.toHaveBeenCalled();
    expect(harness.onFinalTranscript).not.toHaveBeenCalled();
    expect(harness.onError).not.toHaveBeenCalled();
  });

  it("passes on each new partial of a turn once, so stop words can be matched as they are heard", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();

    for (const transcript of ["hello", "hello", "hello again"]) {
      harness.sttSessions[0]?.emitTranscript({
        segmentId: "segment-1",
        transcript,
        isFinal: false,
      });
      await settleSerialQueue();
    }

    expect(harness.onPartialTranscript.mock.calls.map(([input]) => input)).toEqual([
      { segmentId: "segment-1", transcript: "hello" },
      { segmentId: "segment-1", transcript: "hello again" },
    ]);
  });

  it("does not fire onPartialTranscript for filler-only partials, but fires once the partial grows past the filler", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();

    for (const transcript of ["uh", "uh,", "Um", "uh um", "hmm"]) {
      harness.sttSessions[0]?.emitTranscript({
        segmentId: "segment-1",
        transcript,
        isFinal: false,
      });
      await settleSerialQueue();
    }

    expect(harness.onPartialTranscript).not.toHaveBeenCalled();

    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-1",
      transcript: "uh hello",
      isFinal: false,
    });
    await settleSerialQueue();

    expect(harness.onPartialTranscript).toHaveBeenCalledTimes(1);
    expect(harness.onPartialTranscript).toHaveBeenCalledWith({
      segmentId: "segment-1",
      transcript: "uh hello",
    });
  });

  it("does not fire onPartialTranscript for empty or whitespace-only partials", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();

    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-1",
      transcript: "",
      isFinal: false,
    });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-1",
      transcript: "   ",
      isFinal: false,
    });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-1",
      transcript: "ignored final",
      isFinal: true,
    });
    await settleSerialQueue();

    expect(harness.onPartialTranscript).not.toHaveBeenCalled();
  });

  it("does not fire onPartialTranscript from VAD speech_started alone", async () => {
    vi.useFakeTimers();
    try {
      const harness = createControllerHarness();

      await harness.controller.start();
      harness.detector.emit("speech_started");
      await settleSerialQueue();

      await vi.advanceTimersByTimeAsync(5_000);
      await settleSerialQueue();

      expect(harness.onSpeechStarted).toHaveBeenCalledTimes(1);
      expect(harness.onPartialTranscript).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("commits the streaming STT segment when speech stops", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();

    expect(harness.sttSessions[0]?.commitCount).toBe(1);
  });

  it("fires onFinalTranscript after speech stop, commit, and final transcript", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();

    harness.sttSessions[0]?.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-1",
      transcript: "  hello there  ",
      isFinal: true,
      language: "en",
      avgLogprob: -0.2,
      isLowConfidence: false,
    });
    await settleSerialQueue();

    expect(harness.onFinalTranscript).toHaveBeenCalledTimes(1);
    expect(harness.onFinalTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        segmentId: "segment-1",
        transcript: "hello there",
        language: "en",
        avgLogprob: -0.2,
        durationMs: expect.any(Number),
      }),
    );
  });

  it("hands the trace the turn's audio, timing and partial count when audio capture is on", async () => {
    const harness = createControllerHarness({ captureAudio: true });
    const chunk = (fill: number) => Buffer.alloc(320, fill);

    await harness.controller.start();
    await harness.controller.appendClientChunk({
      audioBase64: chunk(1).toString("base64"),
      format: "audio/pcm;rate=16000;bits=16",
    });
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    await harness.controller.appendClientChunk({
      audioBase64: chunk(2).toString("base64"),
      format: "audio/pcm;rate=16000;bits=16",
    });
    harness.sttSessions[0]?.emitTranscript({ segmentId: "s1", transcript: "send", isFinal: false });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "s1",
      transcript: "send it",
      isFinal: false,
    });
    harness.detector.emit("smart_end_verdict", { probability: 0.9, done: true, audioMs: 800 });
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();
    harness.sttSessions[0]?.emitCommitted({ segmentId: "s1", previousSegmentId: null });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "s1",
      transcript: "send it",
      isFinal: true,
    });
    await settleSerialQueue();

    const turnId = harness.onSpeechStarted.mock.calls[0]?.[0]?.turnId;
    expect(turnId).toEqual(expect.any(String));
    expect(harness.onSpeechStopped).toHaveBeenCalledWith({ turnId, speechMs: expect.any(Number) });
    expect(harness.onSmartEndVerdict).toHaveBeenCalledWith({
      turnId,
      probability: 0.9,
      done: true,
      audioMs: 800,
    });
    expect(harness.onFinalTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        turnId,
        transcript: "send it",
        partialCount: 2,
        outcome: "complete",
        usedPartial: false,
        // The pre-roll and the speech, exactly what speech-to-text got.
        audio: { pcm16: [chunk(1), chunk(2)], sampleRate: 16000 },
      }),
    );
  });

  it("keeps no audio when audio capture is off", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    await harness.controller.appendClientChunk({
      audioBase64: Buffer.alloc(320, 2).toString("base64"),
      format: "audio/pcm;rate=16000;bits=16",
    });
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();
    harness.sttSessions[0]?.emitCommitted({ segmentId: "s1", previousSegmentId: null });
    harness.sttSessions[0]?.emitTranscript({ segmentId: "s1", transcript: "hi", isFinal: true });
    await settleSerialQueue();

    expect(harness.onFinalTranscript).toHaveBeenCalledTimes(1);
    expect(harness.onFinalTranscript.mock.calls[0]?.[0]).not.toHaveProperty("audio");
  });

  it("assembles multiple committed final transcripts in commit order", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();

    harness.sttSessions[0]?.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    harness.sttSessions[0]?.emitCommitted({
      segmentId: "segment-2",
      previousSegmentId: "segment-1",
    });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-2",
      transcript: " world ",
      isFinal: true,
    });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-1",
      transcript: " hello ",
      isFinal: true,
    });
    await settleSerialQueue();

    expect(harness.onFinalTranscript).toHaveBeenCalledTimes(1);
    expect(harness.onFinalTranscript).toHaveBeenCalledWith(
      expect.objectContaining({
        segmentId: "segment-1",
        transcript: "hello world",
      }),
    );
  });

  it("fires the finalization timeout with whatever finals arrived", async () => {
    vi.useFakeTimers();
    try {
      const harness = createControllerHarness();

      await harness.controller.start();
      harness.detector.emit("speech_started");
      await settleSerialQueue();
      harness.detector.emit("speech_stopped");
      await settleSerialQueue();

      harness.sttSessions[0]?.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
      harness.sttSessions[0]?.emitCommitted({
        segmentId: "segment-2",
        previousSegmentId: "segment-1",
      });
      harness.sttSessions[0]?.emitTranscript({
        segmentId: "segment-1",
        transcript: "hello",
        isFinal: true,
      });

      await vi.advanceTimersByTimeAsync(10_000);
      await settleSerialQueue();

      expect(harness.onFinalTranscript).toHaveBeenCalledTimes(1);
      expect(harness.onFinalTranscript).toHaveBeenCalledWith(
        expect.objectContaining({
          segmentId: "segment-1",
          transcript: "hello",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not include stale uncommitted finals once committed segments are known", async () => {
    vi.useFakeTimers();
    try {
      const harness = createControllerHarness();

      await harness.controller.start();
      harness.detector.emit("speech_started");
      await settleSerialQueue();
      harness.detector.emit("speech_stopped");
      await settleSerialQueue();

      harness.sttSessions[0]?.emitTranscript({
        segmentId: "stale-segment",
        transcript: "stale text",
        isFinal: true,
      });
      harness.sttSessions[0]?.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
      harness.sttSessions[0]?.emitCommitted({
        segmentId: "segment-2",
        previousSegmentId: "segment-1",
      });
      harness.sttSessions[0]?.emitTranscript({
        segmentId: "segment-1",
        transcript: "fresh text",
        isFinal: true,
      });

      await vi.advanceTimersByTimeAsync(10_000);
      await settleSerialQueue();

      expect(harness.onFinalTranscript).toHaveBeenCalledTimes(1);
      expect(harness.onFinalTranscript).toHaveBeenCalledWith(
        expect.objectContaining({
          segmentId: "segment-1",
          transcript: "fresh text",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("fires the finalization timeout with the newest partial when a turn has no final", async () => {
    vi.useFakeTimers();
    try {
      const harness = createControllerHarness();

      await harness.controller.start();
      harness.detector.emit("speech_started");
      await settleSerialQueue();
      harness.sttSessions[0]?.emitTranscript({
        segmentId: "segment-1",
        transcript: "hello",
        isFinal: false,
      });
      harness.sttSessions[0]?.emitTranscript({
        segmentId: "segment-1",
        transcript: "hello there",
        isFinal: false,
      });
      await settleSerialQueue();
      harness.detector.emit("speech_stopped");
      await settleSerialQueue();
      harness.sttSessions[0]?.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });

      await vi.advanceTimersByTimeAsync(10_000);
      await settleSerialQueue();

      expect(harness.onFinalTranscript).toHaveBeenCalledTimes(1);
      expect(harness.onFinalTranscript).toHaveBeenCalledWith(
        expect.objectContaining({
          segmentId: "segment-1",
          transcript: "hello there",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits longer for the final transcript of a long turn", async () => {
    vi.useFakeTimers();
    try {
      const harness = createControllerHarness();

      await harness.controller.start();
      harness.detector.emit("speech_started");
      await settleSerialQueue();
      await vi.advanceTimersByTimeAsync(90_000);
      harness.detector.emit("speech_stopped");
      await settleSerialQueue();
      harness.sttSessions[0]?.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });

      await vi.advanceTimersByTimeAsync(30_000);
      await settleSerialQueue();
      expect(harness.onFinalTranscript).not.toHaveBeenCalled();

      harness.sttSessions[0]?.emitTranscript({
        segmentId: "segment-1",
        transcript: "a long thought",
        isFinal: true,
      });
      await settleSerialQueue();

      expect(harness.onFinalTranscript).toHaveBeenCalledTimes(1);
      expect(harness.onFinalTranscript).toHaveBeenCalledWith(
        expect.objectContaining({ segmentId: "segment-1", transcript: "a long thought" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a turn waiting for its transcript when the user starts speaking again", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();
    harness.sttSessions[0]?.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });

    harness.detector.emit("speech_started");
    await settleSerialQueue();
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-1",
      transcript: "first part",
      isFinal: true,
    });
    await settleSerialQueue();

    harness.detector.emit("speech_stopped");
    await settleSerialQueue();
    harness.sttSessions[0]?.emitCommitted({
      segmentId: "segment-2",
      previousSegmentId: "segment-1",
    });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-2",
      transcript: "second part",
      isFinal: true,
    });
    await settleSerialQueue();

    expect(harness.onFinalTranscript.mock.calls.map(([input]) => input.transcript)).toEqual([
      "first part",
      "second part",
    ]);
  });

  it("delivers turns in the order they were spoken when a later transcript arrives first", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();

    harness.sttSessions[0]?.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    harness.sttSessions[0]?.emitCommitted({
      segmentId: "segment-2",
      previousSegmentId: "segment-1",
    });
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-2",
      transcript: "second",
      isFinal: true,
    });
    await settleSerialQueue();
    expect(harness.onFinalTranscript).not.toHaveBeenCalled();

    harness.sttSessions[0]?.emitTranscript({
      segmentId: "segment-1",
      transcript: "first",
      isFinal: true,
    });
    await settleSerialQueue();

    expect(harness.onFinalTranscript.mock.calls.map(([input]) => input.transcript)).toEqual([
      "first",
      "second",
    ]);
  });

  it("reports STT errors and attempts one reconnect", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    const firstSession = harness.sttSessions[0];
    firstSession?.emitError(new Error("stream failed"));
    await settleSerialQueue();

    expect(harness.onError).toHaveBeenCalledTimes(1);
    expect(harness.onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "stream failed" }),
    );
    expect(firstSession?.closeCount).toBe(1);
    expect(harness.sttSessions).toHaveLength(2);
    expect(harness.sttSessions[1]?.connectCount).toBe(1);
  });

  it("opens a new STT session at the next turn after two errors closed it", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    harness.sttSessions[0]?.emitError(new Error("first"));
    await settleSerialQueue();
    harness.sttSessions[1]?.emitError(new Error("second"));
    await settleSerialQueue();
    expect(harness.sttSessions).toHaveLength(2);
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();

    harness.detector.emit("speech_started");
    await settleSerialQueue();
    expect(harness.sttSessions).toHaveLength(3);
    await harness.controller.appendClientChunk({
      audioBase64: Buffer.alloc(320, 5).toString("base64"),
      format: "audio/pcm;rate=16000;bits=16",
    });
    expect(harness.sttSessions[2]?.appendedChunks).toEqual([Buffer.alloc(320, 5)]);
  });

  it("reports the turn being spoken and the turn waiting for text as lost when voice stops", async () => {
    const harness = createControllerHarness({ captureAudio: true });
    const chunk = (fill: number) => Buffer.alloc(320, fill);
    const speak = async (fill: number) => {
      await harness.controller.appendClientChunk({
        audioBase64: chunk(fill).toString("base64"),
        format: "audio/pcm;rate=16000;bits=16",
      });
    };

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    await speak(1);
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "s1",
      transcript: "first",
      isFinal: false,
    });
    harness.detector.emit("speech_stopped");
    await settleSerialQueue();
    harness.detector.emit("speech_started");
    await settleSerialQueue();
    await speak(2);
    harness.sttSessions[0]?.emitTranscript({
      segmentId: "s2",
      transcript: "second",
      isFinal: false,
    });
    await harness.controller.stop();

    expect(harness.onFinalTranscript).not.toHaveBeenCalled();
    expect(harness.onTurnLost.mock.calls.map(([turn]) => turn)).toEqual([
      expect.objectContaining({
        reason: "voice turned off before the text came",
        partialText: "first",
        audio: { pcm16: [chunk(1)], sampleRate: 16000 },
      }),
      expect.objectContaining({
        reason: "voice turned off mid-turn",
        partialText: "second",
        audio: { pcm16: [chunk(2)], sampleRate: 16000 },
      }),
    ]);
  });

  it("warns once when a turn has gone 10 s with no text, and not when text came", async () => {
    vi.useFakeTimers();
    try {
      const harness = createControllerHarness();
      await harness.controller.start();

      harness.detector.emit("speech_started");
      await vi.advanceTimersByTimeAsync(9_000);
      expect(harness.onNoText).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(harness.onNoText).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(harness.onNoText).toHaveBeenCalledTimes(1);
      harness.detector.emit("speech_stopped");
      await vi.advanceTimersByTimeAsync(0);

      harness.detector.emit("speech_started");
      await vi.advanceTimersByTimeAsync(1_000);
      harness.sttSessions[0]?.emitTranscript({ segmentId: "s9", transcript: "hi", isFinal: false });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(harness.onNoText).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
