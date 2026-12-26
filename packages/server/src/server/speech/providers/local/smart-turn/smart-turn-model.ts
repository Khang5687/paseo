import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type * as Ort from "onnxruntime-web/wasm";

import { SMART_TURN_FRAMES, smartTurnFeatures } from "./whisper-features.js";

// Smart Turn v3.2 (pipecat-ai/smart-turn, BSD-2): an int8 ONNX model that reads the last 8 s of
// a turn and says whether the speaker is done. Audio only, so it works for any language, but it
// is weakest on Vietnamese (79.4 % on the authors' set), which is why the end-of-talk decision
// does not rest on it alone.
const MODEL_FILE = "smart-turn-v3.2-cpu.onnx";

export function resolveBundledSmartTurnModelPath(): string {
  return fileURLToPath(new URL(`./assets/${MODEL_FILE}`, import.meta.url));
}

export class SmartTurnModel {
  private readonly ort: typeof Ort;
  private readonly session: Ort.InferenceSession;

  // No parameter properties: the speech worker runs this file as plain TypeScript under Node's
  // strip-only mode in development, which rejects them.
  private constructor(ort: typeof Ort, session: Ort.InferenceSession) {
    this.ort = ort;
    this.session = session;
  }

  /**
   * Loads the model on the WebAssembly CPU backend: no native addon, so one build runs on every
   * desktop platform. Rejects when the runtime or the model file cannot be loaded.
   */
  static async load(modelPath = resolveBundledSmartTurnModelPath()): Promise<SmartTurnModel> {
    // Dynamic on purpose: a runtime that fails to load must only turn smart end-of-talk off, not
    // stop the speech worker (and with it every voice session) from starting.
    const ort: typeof Ort = await import("onnxruntime-web/wasm");
    // One thread and no proxy worker: the daemon must not spawn threads for a short job.
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const bytes = await readFile(modelPath);
    const session = await ort.InferenceSession.create(new Uint8Array(bytes), {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    return new SmartTurnModel(ort, session);
  }

  /** Probability (0..1) that the turn is finished. `samples` is 16 kHz mono float PCM. */
  async predict(samples: Float32Array): Promise<number> {
    const features = smartTurnFeatures(samples);
    const tensor = new this.ort.Tensor("float32", features, [
      1,
      features.length / SMART_TURN_FRAMES,
      SMART_TURN_FRAMES,
    ]);
    const outputs = await this.session.run({ [this.session.inputNames[0]]: tensor });
    return Number(outputs[this.session.outputNames[0]].data[0]);
  }
}

export interface SmartTurnPredictor {
  predict(samples: Float32Array): Promise<number>;
}

/**
 * Loads once, on first call. A load failure is logged once and answered with `null` from then
 * on, so smart end-of-talk quietly falls back to the plain silence rule.
 */
export function createSmartTurnLoader(
  load: () => Promise<SmartTurnPredictor>,
): (logger: { warn: (...args: unknown[]) => void }) => Promise<SmartTurnPredictor | null> {
  let loading: Promise<SmartTurnPredictor | null> | null = null;
  return (logger) => {
    loading ??= load().catch((error: unknown) => {
      logger.warn({ err: error }, "Smart Turn model failed to load; using the plain silence rule");
      return null;
    });
    return loading;
  };
}

/** One model per process (the speech worker), shared by every voice session. */
export const loadSharedSmartTurnModel = createSmartTurnLoader(() => SmartTurnModel.load());
