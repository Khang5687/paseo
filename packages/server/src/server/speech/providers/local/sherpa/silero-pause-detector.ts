import { pcm16leToFloat32 } from "../../../audio.js";
import { loadSherpaOnnxNode, type SherpaOnnxNodeModule } from "./sherpa-onnx-node-loader.js";
import { resolveBundledSileroVadModelPath } from "./silero-vad-session.js";
import type { PauseDetector } from "./sherpa-parakeet-stt.js";

const SILERO_THRESHOLD = 0.5;
const SILERO_WINDOW_SIZE = 512;
const SILERO_MIN_SPEECH_SECONDS = 0.25;
const SILERO_BUFFER_SECONDS = 60;

interface SherpaVadHandle {
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  pop(): void;
  reset(): void;
}

/**
 * Silero VAD over the audio the speech-to-text session gets: a pause is speech, then quiet for
 * `pauseSeconds`. Separate from the turn detector, which runs in its own session and only says
 * when the whole turn ended.
 */
export class SileroPauseDetector implements PauseDetector {
  private readonly vad: SherpaVadHandle;
  private pending = new Float32Array(0);
  private talking = false;

  constructor(params: {
    sampleRate: number;
    pauseSeconds: number;
    modelPath?: string;
    loadNative?: () => Pick<SherpaOnnxNodeModule, "Vad">;
  }) {
    const { Vad } = (params.loadNative ?? loadSherpaOnnxNode)();
    if (!Vad) {
      throw new Error("sherpa-onnx-node has no Vad");
    }
    this.vad = new Vad(
      {
        sileroVad: {
          model: params.modelPath ?? resolveBundledSileroVadModelPath(),
          threshold: SILERO_THRESHOLD,
          minSilenceDuration: params.pauseSeconds,
          minSpeechDuration: SILERO_MIN_SPEECH_SECONDS,
          windowSize: SILERO_WINDOW_SIZE,
        },
        sampleRate: params.sampleRate,
        numThreads: 1,
        provider: "cpu",
        debug: 0,
      },
      SILERO_BUFFER_SECONDS,
    ) as SherpaVadHandle;
  }

  accept(pcm16: Buffer): boolean {
    const incoming = pcm16leToFloat32(pcm16, 1);
    let samples = incoming;
    if (this.pending.length > 0) {
      samples = new Float32Array(this.pending.length + incoming.length);
      samples.set(this.pending);
      samples.set(incoming, this.pending.length);
    }
    let paused = false;
    let offset = 0;
    for (; offset + SILERO_WINDOW_SIZE <= samples.length; offset += SILERO_WINDOW_SIZE) {
      this.vad.acceptWaveform(samples.subarray(offset, offset + SILERO_WINDOW_SIZE));
      // Only the start and end of talk matter here; the speech it keeps is not needed.
      while (!this.vad.isEmpty()) this.vad.pop();
      const detected = this.vad.isDetected();
      if (this.talking && !detected) paused = true;
      this.talking = detected;
    }
    this.pending = samples.slice(offset);
    return paused;
  }

  reset(): void {
    this.vad.reset();
    this.pending = new Float32Array(0);
    this.talking = false;
  }
}
