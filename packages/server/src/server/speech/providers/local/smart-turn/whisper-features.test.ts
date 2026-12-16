import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SmartTurnModel, createSmartTurnLoader } from "./smart-turn-model.js";
import {
  SMART_TURN_FRAMES,
  SMART_TURN_WINDOW_SAMPLES,
  smartTurnFeatures,
} from "./whisper-features.js";

// Reference numbers from Hugging Face `WhisperFeatureExtractor(chunk_length=8)` and the
// reference run, for a fixed 2.5 s sweep (see the generator in the PR description).
const fixture = JSON.parse(
  readFileSync(new URL("./whisper-features.fixture.json", import.meta.url), "utf8"),
) as {
  rowMeans: number[];
  spots: { mel: number; frame: number; value: number }[];
};

function sweep(): Float32Array {
  const samples = new Float32Array(Math.round(2.5 * 16000));
  for (let i = 0; i < samples.length; i++) {
    const t = i / 16000;
    samples[i] =
      0.3 * Math.sin(2 * Math.PI * (200 * t + 300 * t * t)) +
      0.05 * Math.sin(2 * Math.PI * 1234 * t);
  }
  return samples;
}

describe("smartTurnFeatures", () => {
  it("matches the Whisper feature extractor the model was trained with", () => {
    const features = smartTurnFeatures(sweep());
    expect(features.length).toBe(80 * SMART_TURN_FRAMES);
    for (const spot of fixture.spots) {
      expect(features[spot.mel * SMART_TURN_FRAMES + spot.frame]).toBeCloseTo(spot.value, 3);
    }
    fixture.rowMeans.forEach((mean, mel) => {
      let sum = 0;
      for (let f = 0; f < SMART_TURN_FRAMES; f++) sum += features[mel * SMART_TURN_FRAMES + f];
      expect(sum / SMART_TURN_FRAMES).toBeCloseTo(mean, 3);
    });
  });

  it("keeps the last 8 seconds of longer audio", () => {
    const long = new Float32Array(SMART_TURN_WINDOW_SAMPLES + 16000);
    long.set(sweep(), long.length - 40000);
    const tail = long.subarray(long.length - SMART_TURN_WINDOW_SAMPLES);
    expect(smartTurnFeatures(long)).toEqual(smartTurnFeatures(tail));
  });

  it("handles empty audio without NaN", () => {
    const features = smartTurnFeatures(new Float32Array(0));
    expect(features.every((value) => Number.isFinite(value))).toBe(true);
  });
});

describe("SmartTurnModel", () => {
  it("loads the bundled model in WebAssembly and scores audio with a stable probability", async () => {
    const model = await SmartTurnModel.load();
    const first = await model.predict(sweep());
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThanOrEqual(1);
    // int8 kernels differ a little between onnxruntime builds, so the value itself is not pinned.
    expect(await model.predict(sweep())).toBe(first);
    // Silence is not a finished sentence the model can be sure about, but it must still answer.
    expect(Number.isFinite(await model.predict(new Float32Array(16000)))).toBe(true);
  }, 30_000);

  it("rejects when the model file is missing", async () => {
    await expect(SmartTurnModel.load("/nonexistent/smart-turn.onnx")).rejects.toThrow();
  });
});

describe("createSmartTurnLoader", () => {
  it("logs a load failure once and answers null every time", async () => {
    const warnings: unknown[][] = [];
    let loads = 0;
    const load = createSmartTurnLoader(async () => {
      loads++;
      throw new Error("no runtime");
    });
    const logger = { warn: (...args: unknown[]) => warnings.push(args) };

    expect(await load(logger)).toBeNull();
    expect(await load(logger)).toBeNull();
    expect(loads).toBe(1);
    expect(warnings).toHaveLength(1);
  });
});
