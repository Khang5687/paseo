import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ort from "onnxruntime-web";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createWakeWordFrameScorer,
  createWakeWordStream,
  WAKE_WORD_FRAME_SAMPLES,
  type WakeWordModels,
} from "./wake-word-pipeline";

const MODELS_DIR = resolve(__dirname, "../../../../expo-two-way-audio/assets/wakeword");
const FIXTURES = resolve(__dirname, "fixtures");

// Fixtures: Kokoro voices, 16 kHz PCM16, 2 s of silence first. Expected scores come from the
// openWakeWord Python pipeline on the same audio (max score and the frame it lands on).
function readPcm(name: string): Uint8Array {
  const wav = readFileSync(resolve(FIXTURES, name));
  const dataAt = wav.indexOf("data", 12) + 8;
  return new Uint8Array(wav.buffer, wav.byteOffset + dataAt, wav.byteLength - dataAt);
}

let models: WakeWordModels;

beforeAll(async () => {
  ort.env.wasm.numThreads = 1;
  const open = (name: string) =>
    ort.InferenceSession.create(readFileSync(resolve(MODELS_DIR, name)), {
      executionProviders: ["wasm"],
    });
  const [mel, embedding, classifier] = await Promise.all([
    open("melspectrogram.onnx"),
    open("embedding_model.onnx"),
    open("hey_jarvis_v0.1.onnx"),
  ]);
  const run = async (session: ort.InferenceSession, data: Float32Array, dims: number[]) => {
    const output = await session.run({
      [session.inputNames[0]]: new ort.Tensor("float32", data, dims),
    });
    return output[session.outputNames[0]].data as Float32Array;
  };
  models = {
    melspectrogram: (samples) => run(mel, samples, [1, samples.length]),
    embedding: (window) => run(embedding, window, [1, 76, 32, 1]),
    classify: async (features) => (await run(classifier, features, [1, 16, 96]))[0],
  };
}, 30_000);

async function frameScores(pcm: Uint8Array): Promise<number[]> {
  const scorer = createWakeWordFrameScorer(models);
  const samples = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
  const scores: number[] = [];
  for (let at = 0; at + WAKE_WORD_FRAME_SAMPLES <= samples.length; at += WAKE_WORD_FRAME_SAMPLES) {
    scores.push((await scorer.scoreFrame(samples.subarray(at, at + WAKE_WORD_FRAME_SAMPLES))) ?? 0);
  }
  return scores;
}

describe("wake word pipeline", () => {
  it("scores 'Hey Jarvis, list chats' the way openWakeWord does", async () => {
    const scores = await frameScores(readPcm("hey-jarvis-list-chats.wav"));
    const max = Math.max(...scores);

    expect(max).toBeCloseTo(0.9964, 2);
    expect(scores.indexOf(max)).toBe(36);
  });

  it("stays quiet on the sound-alike 'Hey Davis, look at this'", async () => {
    const scores = await frameScores(readPcm("hey-davis.wav"));

    expect(Math.max(...scores)).toBeLessThan(0.05);
  });

  it("fires once per wake word on a chunked stream, at the frame that crossed", async () => {
    const hits: { score: number; atSample: number }[] = [];
    const stream = createWakeWordStream(createWakeWordFrameScorer(models), {
      threshold: 0.3,
      onHit: (hit) => hits.push(hit),
    });
    const pcm = readPcm("hey-jarvis-list-chats.wav");
    // Capture chunk sizes are not frame sized: 1024 bytes on Android.
    for (let at = 0; at < pcm.byteLength; at += 1024) {
      stream.push(pcm.subarray(at, at + 1024));
      await stream.idle();
    }

    expect(hits).toHaveLength(1);
    expect(hits[0].score).toBeGreaterThan(0.3);
    // The hit lands while "Jarvis" ends: after 2 s of silence, before the clip ends.
    expect(hits[0].atSample).toBeGreaterThan(32_000);
    expect(hits[0].atSample).toBeLessThan(pcm.byteLength / 2);
  });
});
