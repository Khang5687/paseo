import { array, assert as assertProperty, asyncProperty, integer, record } from "fast-check";
import { describe, expect, it, vi } from "vitest";
import pino from "pino";

import { SherpaOnnxParakeetSTT } from "./sherpa-parakeet-stt.js";
import type {
  PauseDetector,
  SherpaParakeetEngine,
  SherpaParakeetSttConfig,
} from "./sherpa-parakeet-stt.js";
import type {
  StreamingTranscriptionSession,
  TranscriptionResult,
} from "../../../speech-provider.js";

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class TestSherpaOnnxParakeetStt extends SherpaOnnxParakeetSTT {
  public readonly calls: Array<{ audio: Buffer; format: string }> = [];
  public readonly pending: Array<ReturnType<typeof createDeferred<TranscriptionResult>>> = [];

  constructor() {
    super(
      { engine: { sampleRate: 16000 } } as unknown as SherpaParakeetSttConfig,
      pino({ level: "silent" }),
    );
  }

  override async transcribeAudio(
    audioBuffer: Buffer,
    format: string,
  ): Promise<TranscriptionResult> {
    this.calls.push({ audio: Buffer.from(audioBuffer), format });
    const deferred = createDeferred<TranscriptionResult>();
    this.pending.push(deferred);
    return deferred.promise;
  }
}

describe("SherpaOnnxParakeetSTT session", () => {
  it("snapshots segment ids and buffers before async transcription starts", async () => {
    const provider = new TestSherpaOnnxParakeetStt();
    const session = provider.createSession({
      logger: pino({ level: "silent" }),
      language: "en",
    });

    const committed: Array<{ segmentId: string; previousSegmentId: string | null }> = [];
    const transcripts: Array<{ segmentId: string; transcript: string; isFinal: boolean }> = [];

    session.on("committed", (payload) => {
      committed.push(payload);
    });
    session.on("transcript", (payload) => {
      transcripts.push(payload);
    });

    await session.connect();
    const flush = settle;

    session.appendPcm16(Buffer.from([1, 2, 3, 4]));
    session.commit();
    session.appendPcm16(Buffer.from([5, 6, 7, 8]));
    session.commit();

    expect(committed).toHaveLength(2);
    expect(committed[1]?.segmentId).not.toBe(committed[0]?.segmentId);
    expect(committed[0]?.previousSegmentId).toBeNull();
    expect(committed[1]?.previousSegmentId).toBe(committed[0]?.segmentId);

    // Decodes run one at a time, in commit order.
    await flush();
    provider.pending[0]?.resolve({ text: "first", duration: 1 });
    await flush();
    provider.pending[1]?.resolve({ text: "second", duration: 1 });
    await flush();

    expect(provider.calls).toEqual([
      { audio: Buffer.from([1, 2, 3, 4]), format: "audio/pcm;rate=16000" },
      { audio: Buffer.from([5, 6, 7, 8]), format: "audio/pcm;rate=16000" },
    ]);
    expect(transcripts).toHaveLength(2);
    expect(transcripts).toEqual([
      expect.objectContaining({
        segmentId: committed[0].segmentId,
        transcript: "first",
        isFinal: true,
      }),
      expect.objectContaining({
        segmentId: committed[1].segmentId,
        transcript: "second",
        isFinal: true,
      }),
    ]);
  });

  it("declares a 15-second preferred auto-commit window", () => {
    const provider = new TestSherpaOnnxParakeetStt();
    const session = provider.createSession({
      logger: pino({ level: "silent" }),
      language: "en",
    });

    expect(session.preferredAutoCommitSeconds).toBe(15);
  });

  it("applies shared peak-gain normalization once in transcribeAudio", async () => {
    let capturedSamples: Float32Array | null = null;
    const engine: SherpaParakeetEngine = {
      sampleRate: 16000,
      createStream: () => ({ acceptWaveform: () => {}, free: () => {} }),
      acceptWaveform: (_stream, _rate, samples) => {
        capturedSamples = samples;
      },
      recognizer: {
        createStream: () => ({ acceptWaveform: () => {}, free: () => {} }),
        decode: () => {},
        getResult: () => ({ text: "quiet hello" }),
      },
    };

    const provider = new SherpaOnnxParakeetSTT({ engine }, pino({ level: "silent" }));
    // Peak 300 hits the 50x gain cap (15000 / 32768 ≈ 0.4578); a second pass would reach 0.6.
    const quiet = Int16Array.from([300, -150, 0]);
    const result = await provider.transcribeAudio(
      Buffer.from(quiet.buffer, quiet.byteOffset, quiet.byteLength),
      "audio/pcm;rate=16000",
    );

    expect(result.text).toBe("quiet hello");
    expect(capturedSamples).not.toBeNull();
    expect(capturedSamples![0]).toBeCloseTo(15000 / 32768, 3);
    expect(capturedSamples![1]).toBeCloseTo(-7500 / 32768, 3);
    expect(capturedSamples![2]).toBe(0);
  });

  it("sends the opening of an utterance as partials, and only the opening", async () => {
    vi.useFakeTimers();
    try {
      const provider = new TestSherpaOnnxParakeetStt();
      const session = provider.createSession({ logger: pino({ level: "silent" }) });
      const transcripts: Array<{ segmentId: string; transcript: string; isFinal: boolean }> = [];
      session.on("transcript", (payload) => {
        transcripts.push(payload);
      });
      await session.connect();
      // 16 kHz PCM16: 32000 bytes a second, appended in 100 ms frames.
      const frame = Buffer.alloc(3200, 1);
      const speak = async (frames: number) => {
        for (let index = 0; index < frames; index += 1) {
          session.appendPcm16(frame);
          await vi.advanceTimersByTimeAsync(100);
        }
      };

      await speak(3);
      expect(provider.calls).toHaveLength(0);
      await speak(1);
      expect(provider.calls.map((call) => call.audio.length)).toEqual([12800]);
      provider.pending[0]?.resolve({ text: "Wait, run", duration: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(transcripts).toEqual([
        expect.objectContaining({ transcript: "Wait, run", isFinal: false }),
      ]);

      // One decode every 300 ms or more, and none past the opening 2.5 s.
      await speak(40);
      expect(provider.calls.length).toBeGreaterThan(2);
      expect(provider.calls.length).toBeLessThanOrEqual(8);
      expect(Math.max(...provider.calls.map((call) => call.audio.length))).toBeLessThanOrEqual(
        80000,
      );

      // A partial decode that finishes after the utterance ended is not sent.
      const callsBefore = provider.calls.length;
      session.commit();
      for (const pending of provider.pending.slice(1, callsBefore)) {
        pending.resolve({ text: "late opening", duration: 1 });
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(transcripts.some((entry) => entry.transcript === "late opening")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("decodes a long utterance in pieces of 20 s or less, cut where it is quiet", async () => {
    const provider = new ScriptedParakeetStt();
    const session = provider.createSession({ logger: pino({ level: "silent" }) });
    const transcripts: Array<{ transcript: string; isFinal: boolean }> = [];
    session.on("transcript", (payload) => {
      transcripts.push({ transcript: payload.transcript, isFinal: payload.isFinal });
    });
    await session.connect();

    // 50 s of loud speech at 16 kHz, quiet for 100 ms at 17 s and at 34 s.
    for (let frame = 0; frame < 500; frame += 1) {
      session.appendPcm16(pcmFrame(frame === 170 || frame === 340 ? 0 : 3000));
    }
    await settle();
    session.commit();
    await settle();

    const decodes = provider.calls.filter((call) => call.audio.length > OPENING_BYTES);
    expect(decodes.map((call) => call.audio.length)).toEqual([
      // 17.05 s and 34.0 s: inside the quiet frames.
      545_600, 542_400, 512_000,
    ]);
    expect(transcripts).toEqual([
      { transcript: "piece 1", isFinal: false },
      { transcript: "piece 1 piece 2", isFinal: false },
      { transcript: "piece 1 piece 2 piece 3", isFinal: true },
    ]);
  });

  it("keeps the other pieces when one piece fails to decode", async () => {
    const provider = new ScriptedParakeetStt();
    provider.failOn.add(1);
    const session = provider.createSession({ logger: pino({ level: "silent" }) });
    const finals: string[] = [];
    const errors: unknown[] = [];
    session.on("transcript", (payload) => {
      if (payload.isFinal) finals.push(payload.transcript);
    });
    session.on("error", (error) => errors.push(error));
    await session.connect();

    for (let frame = 0; frame < 300; frame += 1) {
      session.appendPcm16(pcmFrame(3000));
    }
    await settle();
    session.commit();
    await settle();

    expect(finals).toEqual(["piece 2"]);
    expect(errors).toEqual([]);
  });

  it("marks a long turn low confidence when the words of its pieces score low, as nonsense does", async () => {
    // 30 s: one piece and the tail, each with word scores like the Omen's Parakeet gave.
    const decodeLongTurn = async (logprob: number) => {
      const provider = new ScriptedParakeetStt();
      provider.pieceLogprob = logprob;
      const session = provider.createSession({ logger: pino({ level: "silent" }) });
      const finals: Array<{ transcript: string; isLowConfidence?: boolean; avgLogprob?: number }> =
        [];
      session.on("transcript", (payload) => {
        if (!payload.isFinal) return;
        const { transcript, isLowConfidence, avgLogprob } = payload;
        finals.push({ transcript, isLowConfidence, avgLogprob });
      });
      await session.connect();
      for (let frame = 0; frame < 300; frame += 1) {
        session.appendPcm16(pcmFrame(3000));
      }
      await settle();
      session.commit();
      await settle();
      return finals;
    };

    // 25 s of speech played backwards scored -0.42 to -0.98 per piece.
    expect(await decodeLongTurn(-0.6)).toEqual([
      { transcript: "piece 1 piece 2", isLowConfidence: true, avgLogprob: expect.closeTo(-0.6) },
    ]);
    // Real talk scored -0.002 to -0.025.
    expect(await decodeLongTurn(-0.02)).toEqual([
      { transcript: "piece 1 piece 2", isLowConfidence: false, avgLogprob: expect.closeTo(-0.02) },
    ]);
  });

  it("decodes each stretch of talk as soon as a pause ends it, so live text grows while the owner talks", async () => {
    const provider = new ScriptedParakeetStt({ pauses: true });
    const session = provider.createSession({ logger: pino({ level: "silent" }) });
    const transcripts: Array<{ transcript: string; isFinal: boolean }> = [];
    session.on("transcript", (payload) => {
      transcripts.push({ transcript: payload.transcript, isFinal: payload.isFinal });
    });
    await session.connect();

    await talk(session, [3, 0.4, 4, 0.4, 3]);
    // Two pieces are decoded before the turn ends, each as its pause began.
    expect(pieceDecodes(provider)).toEqual([3.1, 4.4]);
    expect(transcripts).toEqual([
      { transcript: "opening", isFinal: false },
      { transcript: "piece 1", isFinal: false },
      { transcript: "piece 1 piece 2", isFinal: false },
    ]);

    session.commit();
    await settle();
    expect(pieceDecodes(provider)).toEqual([3.1, 4.4, 3.3]);
    expect(transcripts.at(-1)).toEqual({ transcript: "piece 1 piece 2 piece 3", isFinal: true });
  });

  it("keeps a stretch shorter than a second for the next piece", async () => {
    const provider = new ScriptedParakeetStt({ pauses: true });
    const session = provider.createSession({ logger: pino({ level: "silent" }) });
    await session.connect();

    await talk(session, [0.5, 0.4, 3, 0.4]);
    expect(pieceDecodes(provider)).toEqual([4]);
  });

  it("judges a short turn decoded in pieces only by whether it has text, as when decoded whole", async () => {
    const decodeTurn = async (stretches: number[]) => {
      const provider = new ScriptedParakeetStt({ pauses: true });
      // Short real commands scored as low as -0.47.
      provider.pieceLogprob = -0.45;
      const session = provider.createSession({ logger: pino({ level: "silent" }) });
      const finals: Array<{ isLowConfidence?: boolean }> = [];
      session.on("transcript", (payload) => {
        if (payload.isFinal) finals.push({ isLowConfidence: payload.isLowConfidence });
      });
      await session.connect();
      await talk(session, stretches);
      session.commit();
      await settle();
      return finals;
    };

    expect(await decodeTurn([3, 0.4, 3, 0.4])).toEqual([{ isLowConfidence: false }]);
    // 20 s or more: the words decide, as for any long turn.
    expect(await decodeTurn([6, 0.4, 6, 0.4, 6, 0.4, 3])).toEqual([{ isLowConfidence: true }]);
  });

  it("cuts by length only when the pause detector cannot start", async () => {
    const provider = new ScriptedParakeetStt({
      createPauseDetector: () => {
        throw new Error("no Silero model");
      },
    });
    const session = provider.createSession({ logger: pino({ level: "silent" }) });
    await session.connect();

    await talk(session, [3, 0.4, 3]);
    session.commit();
    await settle();
    expect(pieceDecodes(provider)).toEqual([6.4]);
  });
});

it("rule: while I talk, the live text has every word up to each short pause, and the end text has them all in order", async () => {
  // Tenths of a second, as the frames are.
  const talking = array(
    record({ talk: integer({ min: 3, max: 40 }), quiet: integer({ min: 1, max: 9 }) }),
    { minLength: 1, maxLength: 6 },
  );
  await assertProperty(
    asyncProperty(talking, async (stretches) => {
      const session = new HearsStretchesStt({ pauses: true }).createSession({
        logger: pino({ level: "silent" }),
      });
      const heard: Array<{ transcript: string; isFinal: boolean }> = [];
      session.on("transcript", ({ transcript, isFinal }) => heard.push({ transcript, isFinal }));
      await session.connect();

      const said: string[] = [];
      let sinceLastPiece = 0;
      for (const [index, { talk: talkFrames, quiet }] of stretches.entries()) {
        const speech = pcmFrame(1000 * (index + 1));
        for (let frame = 0; frame < talkFrames; frame += 1) session.appendPcm16(speech);
        said.push(`w${index + 1}`);
        session.appendPcm16(pcmFrame(0));
        await settle();
        sinceLastPiece += talkFrames + 1;
        // Talk of a second or more shows as soon as he pauses.
        if (sinceLastPiece >= 10) {
          expect(heard.at(-1)?.transcript).toBe(said.join(" "));
          sinceLastPiece = 0;
        }
        for (let frame = 1; frame < quiet; frame += 1) session.appendPcm16(pcmFrame(0));
        sinceLastPiece += quiet - 1;
      }
      session.commit();
      await settle();
      expect(heard.filter(({ isFinal }) => isFinal)).toEqual([
        { transcript: said.join(" "), isFinal: true },
      ]);
    }),
  );
});

const OPENING_BYTES = 2.5 * 16000 * 2;

/** 100 ms of 16 kHz PCM16 at one level. */
function pcmFrame(level: number): Buffer {
  const frame = Buffer.alloc(3200);
  for (let index = 0; index < 1600; index += 1) {
    frame.writeInt16LE(index % 2 === 0 ? level : -level, index * 2);
  }
  return frame;
}

async function settle(): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * Appends talk in 100 ms frames: the stretches alternate between speech and quiet, starting with
 * speech, each given in seconds.
 */
async function talk(session: StreamingTranscriptionSession, stretches: number[]): Promise<void> {
  for (const [index, seconds] of stretches.entries()) {
    const level = index % 2 === 0 ? 3000 : 0;
    for (let frame = 0; frame < Math.round(seconds * 10); frame += 1) {
      session.appendPcm16(pcmFrame(level));
      await settle();
    }
  }
}

/** Seconds of audio in each decode longer than the opening, in decode order. */
function pieceDecodes(provider: ScriptedParakeetStt): number[] {
  return provider.calls
    .filter((call) => call.audio.length > OPENING_BYTES)
    .map((call) => call.audio.length / 32000);
}

/** A pause begins at the first quiet frame after speech. */
class QuietFramePauseDetector implements PauseDetector {
  private talking = false;

  accept(pcm16: Buffer): boolean {
    const quiet = pcm16.every((byte) => byte === 0);
    const paused = this.talking && quiet;
    this.talking = !quiet;
    return paused;
  }

  reset(): void {
    this.talking = false;
  }
}

/** Hears "w1" in frames of level 1000, "w2" at 2000 and so on: the words of the audio it got. */
class HearsStretchesStt extends SherpaOnnxParakeetSTT {
  constructor(options: { pauses: boolean }) {
    super(
      {
        engine: { sampleRate: 16000 },
        createPauseDetector: options.pauses ? () => new QuietFramePauseDetector() : undefined,
      } as unknown as SherpaParakeetSttConfig,
      pino({ level: "silent" }),
    );
  }

  override async transcribeAudio(audioBuffer: Buffer): Promise<TranscriptionResult> {
    const levels = new Set<number>();
    for (let offset = 0; offset < audioBuffer.length; offset += 3200) {
      levels.add(audioBuffer.readInt16LE(offset));
    }
    levels.delete(0);
    const text = [...levels].map((level) => `w${level / 1000}`).join(" ");
    return { text, duration: 1, isLowConfidence: text === "" };
  }
}

/** Answers each decode at once: openings get "opening", pieces "piece N" in decode order. */
class ScriptedParakeetStt extends SherpaOnnxParakeetSTT {
  public readonly calls: Array<{ audio: Buffer }> = [];
  public readonly failOn = new Set<number>();
  /** Each piece's words get this score, as Parakeet's per-word log probabilities. */
  public pieceLogprob: number | undefined;
  private pieces = 0;

  constructor(
    options: {
      pauses?: boolean;
      createPauseDetector?: SherpaParakeetSttConfig["createPauseDetector"];
    } = {},
  ) {
    super(
      {
        engine: { sampleRate: 16000 },
        createPauseDetector:
          options.createPauseDetector ??
          (options.pauses ? () => new QuietFramePauseDetector() : undefined),
      } as unknown as SherpaParakeetSttConfig,
      pino({ level: "silent" }),
    );
  }

  override async transcribeAudio(audioBuffer: Buffer): Promise<TranscriptionResult> {
    this.calls.push({ audio: Buffer.from(audioBuffer) });
    // Parakeet gives no words for silence (`transcribeAudio` skips it by its peak).
    if (audioBuffer.every((byte) => byte === 0)) {
      return { text: "", duration: 1, isLowConfidence: true };
    }
    if (audioBuffer.length <= OPENING_BYTES) return { text: "opening", duration: 1 };
    this.pieces += 1;
    if (this.failOn.has(this.pieces)) throw new Error("decode failed");
    if (this.pieceLogprob === undefined) return { text: `piece ${this.pieces}`, duration: 1 };
    const logprobs = [
      { token: "piece", logprob: this.pieceLogprob },
      { token: `${this.pieces}`, logprob: this.pieceLogprob },
    ];
    return {
      text: `piece ${this.pieces}`,
      duration: 1,
      logprobs,
      avgLogprob: this.pieceLogprob,
    };
  }
}
