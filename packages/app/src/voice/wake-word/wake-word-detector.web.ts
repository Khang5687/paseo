import type { InferenceSession, Tensor as OrtTensor } from "onnxruntime-web/wasm";
import { Asset } from "expo-asset";
import { toErrorMessage } from "@/utils/error-messages";
import type { WakeWordDetector } from "./wake-word-detector-types";
import {
  createWakeWordFrameScorer,
  createWakeWordStream,
  WAKE_WORD_SAMPLE_RATE,
  type WakeWordModels,
  type WakeWordStream,
} from "./wake-word-pipeline";

export function isWakeWordSupported(): boolean {
  return typeof WebAssembly === "object";
}

let modelsPromise: Promise<WakeWordModels> | null = null;

async function run(
  Tensor: typeof OrtTensor,
  session: InferenceSession,
  data: Float32Array,
  dims: number[],
): Promise<Float32Array> {
  const output = await session.run({ [session.inputNames[0]]: new Tensor("float32", data, dims) });
  return output[session.outputNames[0]].data as Float32Array;
}

async function loadModels(): Promise<WakeWordModels> {
  // Loaded on first use, so voice without the wake word never fetches ORT and its 11 MB wasm.
  const ort = await import("onnxruntime-web/wasm");
  // One thread: the threaded build spawns workers from its own URL, which Metro does not serve.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = {
    wasm: Asset.fromModule(require("onnxruntime-web/dist/ort-wasm-simd-threaded.wasm")).uri,
  };
  const open = (moduleId: number) =>
    ort.InferenceSession.create(Asset.fromModule(moduleId).uri, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
  const [mel, embedding, classifier] = await Promise.all([
    open(require("@getpaseo/expo-two-way-audio/assets/wakeword/melspectrogram.onnx")),
    open(require("@getpaseo/expo-two-way-audio/assets/wakeword/embedding_model.onnx")),
    open(require("@getpaseo/expo-two-way-audio/assets/wakeword/hey_jarvis_v0.1.onnx")),
  ]);
  const { Tensor } = ort;
  return {
    melspectrogram: (samples) => run(Tensor, mel, samples, [1, samples.length]),
    embedding: (window) => run(Tensor, embedding, window, [1, 76, 32, 1]),
    classify: async (features) => (await run(Tensor, classifier, features, [1, 16, 96]))[0],
  };
}

export function createWakeWordDetector(): WakeWordDetector {
  let stream: WakeWordStream | null = null;
  let fedSamples = 0;
  let startToken = 0;

  return {
    async start(options) {
      const token = ++startToken;
      modelsPromise ??= loadModels();
      let models: WakeWordModels;
      try {
        models = await modelsPromise;
      } catch (error) {
        modelsPromise = null;
        console.warn("[WakeWord] Failed to load the models:", error);
        if (token === startToken) options.onError(`load: ${toErrorMessage(error)}`);
        return false;
      }
      if (token !== startToken) return false;
      fedSamples = 0;
      const running = createWakeWordStream(createWakeWordFrameScorer(models), {
        threshold: options.threshold,
        onHit: ({ score, atSample }) => {
          options.onHit({ score, lagMs: ((fedSamples - atSample) * 1000) / WAKE_WORD_SAMPLE_RATE });
        },
        // One failure turns the detector off, as on Android, instead of a warning per frame.
        onError: (error) => {
          if (stream !== running) return;
          console.warn("[WakeWord] Scoring failed:", error);
          running.reset();
          stream = null;
          options.onError(`score: ${toErrorMessage(error)}`);
        },
      });
      stream = running;
      return true;
    },
    stop() {
      startToken += 1;
      stream?.reset();
      stream = null;
    },
    feed(pcm) {
      if (!stream) return;
      fedSamples += pcm.byteLength / 2;
      stream.push(pcm);
    },
    setThreshold(threshold) {
      stream?.setThreshold(threshold);
    },
  };
}
