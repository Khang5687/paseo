// openWakeWord's streaming pipeline ("Hey Jarvis"), the same steps as the Kotlin port in
// packages/expo-two-way-audio (WakeWordDetector.kt) and the openWakeWord 0.6.0 reference:
//   every 80 ms frame (1280 samples at 16 kHz, int16 values as floats):
//   mel   = melspectrogram(last 480 samples of the previous audio + frame) / 10 + 2  -> 8 x 32
//   the mel window starts as 76 rows of ones and keeps the last 76 rows
//   embedding = embedding_model(mel window)                                         -> 96
//   the last 16 embeddings feed the classifier, which gives the score
// Scores start once 16 real embeddings exist (1.28 s after start), so a fresh pipeline never
// scores the padding.

export const WAKE_WORD_SAMPLE_RATE = 16000;
export const WAKE_WORD_FRAME_SAMPLES = 1280;
const CONTEXT_SAMPLES = 480;
const MEL_BINS = 32;
const MEL_WINDOW_ROWS = 76;
const EMBEDDING_SIZE = 96;
const FEATURE_WINDOW = 16;

/** The three ONNX models, behind whatever runtime the platform has. */
export interface WakeWordModels {
  /** 1760 samples in; the raw melspectrogram rows out (8 x 32, row-major). */
  melspectrogram(samples: Float32Array): Promise<Float32Array>;
  /** 76 x 32 mel rows in; 96 values out. */
  embedding(melWindow: Float32Array): Promise<Float32Array>;
  /** 16 x 96 embeddings in; the wake word score (0..1) out. */
  classify(features: Float32Array): Promise<number>;
}

export interface WakeWordFrameScorer {
  /** One 1280-sample frame; null while the pipeline warms up. */
  scoreFrame(frame: Int16Array): Promise<number | null>;
  reset(): void;
}

export function createWakeWordFrameScorer(models: WakeWordModels): WakeWordFrameScorer {
  const input = new Float32Array(CONTEXT_SAMPLES + WAKE_WORD_FRAME_SAMPLES);
  const mel = new Float32Array(MEL_WINDOW_ROWS * MEL_BINS);
  const features = new Float32Array(FEATURE_WINDOW * EMBEDDING_SIZE);
  let realEmbeddings = 0;

  function reset(): void {
    input.fill(0);
    mel.fill(1);
    features.fill(0);
    realEmbeddings = 0;
  }
  reset();

  return {
    reset,
    async scoreFrame(frame) {
      if (frame.length !== WAKE_WORD_FRAME_SAMPLES) {
        throw new Error(`Wake word frames are ${WAKE_WORD_FRAME_SAMPLES} samples`);
      }
      // Shift the previous frame's last 480 samples to the front, then append the new frame.
      input.copyWithin(0, WAKE_WORD_FRAME_SAMPLES);
      for (let i = 0; i < WAKE_WORD_FRAME_SAMPLES; i += 1) {
        input[CONTEXT_SAMPLES + i] = frame[i];
      }
      const rows = await models.melspectrogram(input);
      const newRows = Math.min(MEL_WINDOW_ROWS, rows.length / MEL_BINS);
      mel.copyWithin(0, newRows * MEL_BINS);
      const start = (MEL_WINDOW_ROWS - newRows) * MEL_BINS;
      for (let i = 0; i < newRows * MEL_BINS; i += 1) {
        mel[start + i] = rows[i] / 10 + 2;
      }
      const embedding = await models.embedding(mel);
      features.copyWithin(0, EMBEDDING_SIZE);
      features.set(embedding.subarray(0, EMBEDDING_SIZE), (FEATURE_WINDOW - 1) * EMBEDDING_SIZE);
      realEmbeddings = Math.min(FEATURE_WINDOW, realEmbeddings + 1);
      if (realEmbeddings < FEATURE_WINDOW) {
        return null;
      }
      return await models.classify(features);
    },
  };
}

export interface WakeWordHit {
  score: number;
  /** Samples fed since the stream started, up to the end of the frame that fired. */
  atSample: number;
}

export interface WakeWordStreamOptions {
  threshold: number;
  /** After a hit, further hits are ignored for this long (one "Hey Jarvis" fires once). */
  refractoryMs?: number;
  onHit(hit: WakeWordHit): void;
  onError?(error: unknown): void;
}

export interface WakeWordStream {
  /** Little-endian PCM16 mono 16 kHz, any chunk size. Scoring runs one frame at a time. */
  push(pcm: Uint8Array): void;
  setThreshold(threshold: number): void;
  reset(): void;
  /** Resolves once every frame pushed so far is scored. */
  idle(): Promise<void>;
}

const DEFAULT_REFRACTORY_MS = 2000;
// Frames queued beyond this are dropped (oldest first) so a slow device never builds a backlog
// that would make a hit arrive seconds late.
const MAX_QUEUED_FRAMES = 12;

export function createWakeWordStream(
  scorer: WakeWordFrameScorer,
  options: WakeWordStreamOptions,
): WakeWordStream {
  let threshold = options.threshold;
  const refractorySamples =
    ((options.refractoryMs ?? DEFAULT_REFRACTORY_MS) * WAKE_WORD_SAMPLE_RATE) / 1000;
  let pending = new Int16Array(WAKE_WORD_FRAME_SAMPLES);
  let pendingLength = 0;
  let fedSamples = 0;
  let lastHitAt = Number.NEGATIVE_INFINITY;
  let generation = 0;
  const queue: { frame: Int16Array; endSample: number }[] = [];
  let running: Promise<void> | null = null;

  async function drain(runGeneration: number): Promise<void> {
    // reset() bumps the generation while a frame is scored; the next one then stops the drain.
    const current = () => runGeneration === generation;
    while (queue.length > 0 && current()) {
      const item = queue.shift()!;
      let score: number | null;
      try {
        score = await scorer.scoreFrame(item.frame);
      } catch (error) {
        options.onError?.(error);
        return;
      }
      if (!current() || score === null || score < threshold) continue;
      if (item.endSample - lastHitAt < refractorySamples) continue;
      lastHitAt = item.endSample;
      options.onHit({ score, atSample: item.endSample });
    }
  }

  function schedule(): void {
    if (running) return;
    const runGeneration = generation;
    running = drain(runGeneration).finally(() => {
      running = null;
      if (queue.length > 0) schedule();
    });
  }

  return {
    push(pcm) {
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      const samples = Math.floor(pcm.byteLength / 2);
      for (let i = 0; i < samples; i += 1) {
        pending[pendingLength] = view.getInt16(i * 2, true);
        pendingLength += 1;
        fedSamples += 1;
        if (pendingLength === WAKE_WORD_FRAME_SAMPLES) {
          queue.push({ frame: pending, endSample: fedSamples });
          if (queue.length > MAX_QUEUED_FRAMES) queue.shift();
          pending = new Int16Array(WAKE_WORD_FRAME_SAMPLES);
          pendingLength = 0;
        }
      }
      if (queue.length > 0) schedule();
    },
    setThreshold(next) {
      threshold = next;
    },
    reset() {
      generation += 1;
      queue.length = 0;
      pendingLength = 0;
      fedSamples = 0;
      lastHitAt = Number.NEGATIVE_INFINITY;
      scorer.reset();
    },
    async idle() {
      for (let pass = running; pass; pass = running) {
        await pass;
      }
    },
  };
}
