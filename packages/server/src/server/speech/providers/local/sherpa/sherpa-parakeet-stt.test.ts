import { describe, expect, it, vi } from "vitest";
import pino from "pino";

import { SherpaOnnxParakeetSTT } from "./sherpa-parakeet-stt.js";
import type { SherpaParakeetSttConfig } from "./sherpa-parakeet-stt.js";
import type { TranscriptionResult } from "../../../speech-provider.js";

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

    session.appendPcm16(Buffer.from([1, 2, 3, 4]));
    session.commit();
    session.appendPcm16(Buffer.from([5, 6, 7, 8]));
    session.commit();

    expect(committed).toHaveLength(2);
    expect(committed[1]?.segmentId).not.toBe(committed[0]?.segmentId);
    expect(committed[0]?.previousSegmentId).toBeNull();
    expect(committed[1]?.previousSegmentId).toBe(committed[0]?.segmentId);

    expect(provider.calls).toEqual([
      { audio: Buffer.from([1, 2, 3, 4]), format: "audio/pcm;rate=16000" },
      { audio: Buffer.from([5, 6, 7, 8]), format: "audio/pcm;rate=16000" },
    ]);

    provider.pending[0]?.resolve({ text: "first", duration: 1 });
    provider.pending[1]?.resolve({ text: "second", duration: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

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
});
