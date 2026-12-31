import { describe, expect, it } from "vitest";

import type { SherpaOnnxNodeModule } from "./sherpa-onnx-node-loader.js";
import { SileroPauseDetector } from "./silero-pause-detector.js";

/**
 * Stands in for Silero: talk is detected while windows are loud, and it ends after
 * `minSilenceDuration` of quiet windows, as sherpa's VAD does.
 */
function fakeSilero(configs: unknown[]): () => Pick<SherpaOnnxNodeModule, "Vad"> {
  class FakeVad {
    private readonly quietWindowsToEnd: number;
    private detected = false;
    private quietWindows = 0;
    private segments = 0;

    constructor(config: { sileroVad: { minSilenceDuration: number; windowSize: number } }) {
      configs.push(config);
      const windowSeconds = config.sileroVad.windowSize / 16000;
      this.quietWindowsToEnd = Math.ceil(config.sileroVad.minSilenceDuration / windowSeconds);
    }

    acceptWaveform(samples: Float32Array): void {
      expect(samples.length).toBe(512);
      const loud = samples.some((sample) => Math.abs(sample) > 0.01);
      if (loud) {
        this.detected = true;
        this.quietWindows = 0;
        return;
      }
      this.quietWindows += 1;
      if (this.detected && this.quietWindows >= this.quietWindowsToEnd) {
        this.detected = false;
        this.segments += 1;
      }
    }
    isDetected(): boolean {
      return this.detected;
    }
    isEmpty(): boolean {
      return this.segments === 0;
    }
    pop(): void {
      this.segments -= 1;
    }
    reset(): void {
      this.detected = false;
      this.quietWindows = 0;
      this.segments = 0;
    }
  }
  return () => ({ Vad: FakeVad as unknown as SherpaOnnxNodeModule["Vad"] });
}

/** 100 ms of 16 kHz PCM16; not a whole number of Silero windows. */
function frame(level: number): Buffer {
  const pcm = Buffer.alloc(3200);
  for (let index = 0; index < 1600; index += 1) {
    pcm.writeInt16LE(index % 2 === 0 ? level : -level, index * 2);
  }
  return pcm;
}

describe("SileroPauseDetector", () => {
  it("reports a pause once, in the frame where the quiet after talk reaches the pause length", () => {
    const configs: unknown[] = [];
    const detector = new SileroPauseDetector({
      sampleRate: 16000,
      pauseSeconds: 0.3,
      modelPath: "silero-vad/silero_vad.onnx",
      loadNative: fakeSilero(configs),
    });
    expect(configs).toEqual([
      expect.objectContaining({
        sileroVad: expect.objectContaining({
          model: "silero-vad/silero_vad.onnx",
          minSilenceDuration: 0.3,
        }),
        sampleRate: 16000,
      }),
    ]);

    const heard = (level: number, frames: number) =>
      Array.from({ length: frames }, () => detector.accept(frame(level)));

    // Quiet before any talk is no pause.
    expect(heard(0, 5)).toEqual([false, false, false, false, false]);
    expect(heard(3000, 10).some(Boolean)).toBe(false);
    // 0.3 s of 32 ms windows: the 10th quiet window ends in the 4th quiet frame.
    expect(heard(0, 8)).toEqual([false, false, false, true, false, false, false, false]);
    expect(heard(3000, 5).some(Boolean)).toBe(false);
    expect(heard(0, 4)).toEqual([false, false, false, true]);
  });

  it("forgets the talk so far on reset", () => {
    const detector = new SileroPauseDetector({
      sampleRate: 16000,
      pauseSeconds: 0.3,
      loadNative: fakeSilero([]),
    });
    for (let index = 0; index < 10; index += 1) detector.accept(frame(3000));
    detector.reset();
    const after = Array.from({ length: 8 }, () => detector.accept(frame(0)));
    expect(after.some(Boolean)).toBe(false);
  });
});
