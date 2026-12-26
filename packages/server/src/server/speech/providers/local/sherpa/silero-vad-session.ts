import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

import { pcm16leToFloat32 } from "../../../audio.js";
import type { TurnDetectionSession } from "../../../turn-detection-provider.js";
import { loadSherpaOnnxNode } from "./sherpa-onnx-node-loader.js";
import {
  SmartEndMonitor,
  type SmartEndMonitorConfig,
  type SmartEndPredict,
} from "../smart-turn/smart-end-monitor.js";
import { loadSharedSmartTurnModel } from "../smart-turn/smart-turn-model.js";

const DEFAULT_SAMPLE_RATE = 16000;
const DEFAULT_BUFFER_SIZE_SECONDS = 60;
const DEFAULT_SILERO_THRESHOLD = 0.5;
const DEFAULT_WINDOW_SIZE = 512;

// Silero internal durations — kept low so isDetected() tracks actual sound.
// Our own state machine handles speech confirmation and end-of-speech detection.
const SILERO_MIN_SILENCE_DURATION = 0.2;
const SILERO_MIN_SPEECH_DURATION = 0.1;

// Our boundary detection thresholds (in milliseconds).
const DEFAULT_CONFIRM_MS = 800;
const DEFAULT_SILENCE_MS = 1000;

interface SherpaVadHandle {
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  flush(): void;
  reset(): void;
}

interface SherpaCircularBufferHandle {
  push(samples: Float32Array): void;
  get(startIndex: number, n: number, enableExternalBuffer?: boolean): Float32Array;
  pop(n: number): void;
  size(): number;
  head(): number;
  reset(): void;
}

interface SherpaVadModule {
  Vad: new (config: Record<string, unknown>, bufferSizeInSeconds: number) => SherpaVadHandle;
  CircularBuffer: new (capacity: number) => SherpaCircularBufferHandle;
}

export function resolveBundledSileroVadModelPath(): string {
  return fileURLToPath(new URL("./assets/silero_vad.onnx", import.meta.url));
}

export interface SherpaSileroVadSessionConfig {
  modelPath?: string;
  sampleRate?: number;
  threshold?: number;
  windowSize?: number;
  bufferSizeInSeconds?: number;
  confirmMs?: number;
  silenceMs?: number;
  /** Loads the Smart Turn predictor for smart end-of-talk; `null` when it is unavailable. */
  loadSmartTurn?: () => Promise<{ predict: SmartEndPredict } | null>;
  /** Overrides for the smart end-of-talk timings; measurements and tests only. */
  smartEndTuning?: Pick<SmartEndMonitorConfig, "pauseMs" | "backstopMs" | "threshold">;
  loadNative?: () => Pick<ReturnType<typeof loadSherpaOnnxNode>, "Vad" | "CircularBuffer">;
}

type VadPhase =
  | { state: "idle" }
  | { state: "confirming"; startedAt: number }
  | { state: "speaking" }
  | { state: "ending"; startedAt: number };

export class SherpaSileroVadSession extends EventEmitter implements TurnDetectionSession {
  public readonly requiredSampleRate: number;

  private readonly vad: SherpaVadHandle;
  private readonly inputBuffer: SherpaCircularBufferHandle;
  private readonly windowSize: number;
  private readonly msPerWindow: number;
  private readonly defaultConfirmMs: number;
  private confirmMs: number;
  private readonly silenceMs: number;
  private connected = false;
  private phase: VadPhase = { state: "idle" };
  private windowTimestamp = 0;
  private readonly logger;
  private readonly loadSmartTurn: () => Promise<{ predict: SmartEndPredict } | null>;
  private readonly smartEndTuning: SherpaSileroVadSessionConfig["smartEndTuning"];
  private smartEndWanted = false;
  private smartEnd: SmartEndMonitor | null = null;

  constructor(params: {
    logger: { debug: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
    config?: SherpaSileroVadSessionConfig;
    loadNative?: () => Pick<ReturnType<typeof loadSherpaOnnxNode>, "Vad" | "CircularBuffer">;
  }) {
    super();
    this.logger = params.logger;
    const config = params.config ?? {};
    this.loadSmartTurn = config.loadSmartTurn ?? (() => loadSharedSmartTurnModel(params.logger));
    this.smartEndTuning = config.smartEndTuning;
    this.requiredSampleRate = config.sampleRate ?? DEFAULT_SAMPLE_RATE;
    this.windowSize = config.windowSize ?? DEFAULT_WINDOW_SIZE;
    this.msPerWindow = (this.windowSize / this.requiredSampleRate) * 1000;
    this.defaultConfirmMs = config.confirmMs ?? DEFAULT_CONFIRM_MS;
    this.confirmMs = this.defaultConfirmMs;
    this.silenceMs = config.silenceMs ?? DEFAULT_SILENCE_MS;

    const threshold = config.threshold ?? DEFAULT_SILERO_THRESHOLD;

    this.logger.debug(
      {
        threshold,
        sileroMinSilenceDuration: SILERO_MIN_SILENCE_DURATION,
        sileroMinSpeechDuration: SILERO_MIN_SPEECH_DURATION,
        confirmMs: this.confirmMs,
        silenceMs: this.silenceMs,
        windowSize: this.windowSize,
        msPerWindow: this.msPerWindow,
        sampleRate: this.requiredSampleRate,
      },
      "[VAD] Initializing Silero VAD session",
    );

    const sherpa = (
      config.loadNative ??
      params.loadNative ??
      loadSherpaOnnxNode
    )() as unknown as SherpaVadModule;
    this.vad = new sherpa.Vad(
      {
        sileroVad: {
          model: config.modelPath ?? resolveBundledSileroVadModelPath(),
          threshold,
          minSilenceDuration: SILERO_MIN_SILENCE_DURATION,
          minSpeechDuration: SILERO_MIN_SPEECH_DURATION,
          windowSize: this.windowSize,
        },
        sampleRate: this.requiredSampleRate,
        numThreads: 1,
        provider: "cpu",
        debug: 0,
      },
      config.bufferSizeInSeconds ?? DEFAULT_BUFFER_SIZE_SECONDS,
    );
    this.inputBuffer = new sherpa.CircularBuffer(
      (config.bufferSizeInSeconds ?? DEFAULT_BUFFER_SIZE_SECONDS) * this.requiredSampleRate,
    );
  }

  async connect(): Promise<void> {
    this.connected = true;
  }

  appendPcm16(pcm16le: Buffer): void {
    if (!this.connected) {
      this.emit("error", new Error("Turn detection session not connected"));
      return;
    }
    if (pcm16le.length === 0) {
      return;
    }

    try {
      const samples = pcm16leToFloat32(pcm16le, 1);
      this.inputBuffer.push(samples);
      let windowsProcessed = 0;
      while (this.inputBuffer.size() > this.windowSize) {
        const window = this.inputBuffer.get(this.inputBuffer.head(), this.windowSize, false);
        this.inputBuffer.pop(this.windowSize);
        this.vad.acceptWaveform(window);
        this.smartEnd?.pushAudio(window);
        this.windowTimestamp += this.msPerWindow;
        windowsProcessed++;
        this.stepStateMachine();
      }
    } catch (error) {
      this.emit("error", error instanceof Error ? error : new Error(String(error)));
    }
  }

  flush(): void {
    if (!this.connected) {
      return;
    }

    try {
      this.logger.debug({ phase: this.phase.state }, "[VAD] Flushing remaining audio");
      this.vad.flush();
      this.stepStateMachine();
      if (this.phase.state === "speaking" || this.phase.state === "ending") {
        this.logger.debug("[VAD] Forcing speech_stopped after flush");
        this.phase = { state: "idle" };
        this.emit("speech_stopped");
      } else if (this.phase.state === "confirming") {
        this.logger.debug("[VAD] Discarding unconfirmed speech on flush");
        this.phase = { state: "idle" };
      }
    } catch (error) {
      this.emit("error", error instanceof Error ? error : new Error(String(error)));
    }
  }

  reset(): void {
    try {
      this.vad.reset();
      this.inputBuffer.reset();
    } catch {
      // ignore native cleanup failures
    } finally {
      this.phase = { state: "idle" };
      this.smartEnd?.reset();
    }
  }

  setSpeechConfirmMs(ms: number | null): void {
    this.confirmMs = ms ?? this.defaultConfirmMs;
    this.logger.debug({ confirmMs: this.confirmMs }, "[VAD] speech confirm window changed");
  }

  /**
   * Smart end-of-talk: after a short quiet the Smart Turn model decides whether the speaker is
   * done, instead of a fixed second of silence. Until the model has loaded (or when it cannot),
   * the fixed rule stays.
   */
  setSmartEnd(enabled: boolean): void {
    if (enabled === this.smartEndWanted) return;
    this.smartEndWanted = enabled;
    if (!enabled) {
      this.smartEnd = null;
      return;
    }
    void this.startSmartEnd();
  }

  private async startSmartEnd(): Promise<void> {
    const model = await this.loadSmartTurn();
    if (!model || !this.smartEndWanted || this.smartEnd) return;
    this.smartEnd = new SmartEndMonitor({
      ...this.smartEndTuning,
      fallbackSilenceMs: this.silenceMs,
      predict: (samples) => model.predict(samples),
      onFailure: (error) =>
        this.logger.warn({ err: error }, "[VAD] Smart Turn failed; using the plain silence rule"),
      onVerdict: (verdict) => {
        this.logger.debug(verdict, "[VAD] Smart Turn verdict");
        this.emit("smart_end_verdict", verdict);
      },
    });
  }

  close(): void {
    this.reset();
    this.connected = false;
    this.windowTimestamp = 0;
    this.smartEndWanted = false;
    this.smartEnd = null;
  }

  private stepStateMachine(): void {
    const detected = this.vad.isDetected();
    const now = this.windowTimestamp;

    switch (this.phase.state) {
      case "idle": {
        if (detected) {
          this.logger.debug({ now }, "[VAD] idle → confirming (detection started)");
          this.smartEnd?.markTurnStart();
          this.phase = { state: "confirming", startedAt: now };
        }
        break;
      }

      case "confirming": {
        if (!detected) {
          const elapsed = now - this.phase.startedAt;
          this.logger.debug(
            { elapsed, confirmMs: this.confirmMs },
            "[VAD] confirming → idle (detection dropped before confirmation)",
          );
          this.phase = { state: "idle" };
          break;
        }
        const elapsed = now - this.phase.startedAt;
        if (elapsed >= this.confirmMs) {
          this.logger.debug(
            { elapsed, confirmMs: this.confirmMs },
            "[VAD] confirming → speaking (speech confirmed)",
          );
          this.phase = { state: "speaking" };
          this.emit("speech_started");
        }
        break;
      }

      case "speaking": {
        if (!detected) {
          this.logger.debug({ now }, "[VAD] speaking → ending (silence started)");
          this.phase = { state: "ending", startedAt: now };
        }
        break;
      }

      case "ending": {
        if (detected) {
          this.smartEnd?.cancelPause();
          this.logger.debug(
            { elapsed: now - this.phase.startedAt },
            "[VAD] ending → speaking (speech resumed)",
          );
          this.phase = { state: "speaking" };
          break;
        }
        const elapsed = now - this.phase.startedAt;
        const stop = this.smartEnd
          ? this.smartEnd.step(elapsed) === "stop"
          : elapsed >= this.silenceMs;
        if (stop) {
          this.logger.debug(
            { elapsed, silenceMs: this.silenceMs },
            "[VAD] ending → idle (speech stopped)",
          );
          this.phase = { state: "idle" };
          this.emit("speech_stopped");
        }
        break;
      }
    }
  }
}
