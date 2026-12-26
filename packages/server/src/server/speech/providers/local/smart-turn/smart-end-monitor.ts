import { SMART_TURN_SAMPLE_RATE, SMART_TURN_WINDOW_SAMPLES } from "./whisper-features.js";

/** Quiet this long after speech is when Smart Turn is asked whether the speaker is done. */
export const SMART_END_PAUSE_MS = 300;
/** Silence after which the turn ends even if Smart Turn keeps saying "not done". */
export const SMART_END_BACKSTOP_MS = 2500;
/** Silence rule used while the model has failed: what the VAD did before smart end. */
const DEFAULT_FALLBACK_SILENCE_MS = 1000;
/** Smart Turn's own cut: above it the turn is finished. */
const DONE_PROBABILITY = 0.5;
/** Audio kept from before the VAD noticed the first sound. */
const LEAD_IN_MS = 300;

export type SmartEndPredict = (samples: Float32Array) => Promise<number>;

export interface SmartEndMonitorConfig {
  /** Probability that the turn in `samples` (16 kHz mono float) is finished. */
  predict: SmartEndPredict;
  /** Called once when the model fails; the monitor then uses the plain silence rule. */
  onFailure?: (error: unknown) => void;
  /** Every answer that still mattered, for logs and measurements. */
  onVerdict?: (verdict: { probability: number; done: boolean; audioMs: number }) => void;
  pauseMs?: number;
  backstopMs?: number;
  threshold?: number;
  /** Quiet after which the turn ends once the model has failed. */
  fallbackSilenceMs?: number;
}

/**
 * The end-of-talk decision for the VAD's silence phase. The VAD feeds it every audio window and
 * asks `step()` how long the speaker has been quiet; the answer is "stop" or "wait". After
 * `pauseMs` of quiet it asks Smart Turn once (off the audio thread: the answer lands in a later
 * window); a "done" verdict stops at once, "not done" waits for the backstop. Sound resuming
 * cancels the question in flight.
 */
export class SmartEndMonitor {
  private readonly predict: SmartEndPredict;
  private readonly onFailure: ((error: unknown) => void) | undefined;
  private readonly onVerdict: SmartEndMonitorConfig["onVerdict"];
  private readonly pauseMs: number;
  private readonly backstopMs: number;
  private readonly threshold: number;
  private readonly fallbackSilenceMs: number;

  private readonly ring = new Float32Array(SMART_TURN_WINDOW_SAMPLES);
  /** Total samples ever pushed; the ring holds the last `min(total, ring.length)`. */
  private total = 0;
  private turnStartTotal = 0;
  private failed = false;
  /** One entry per silence: the question in flight and its answer. */
  private pause: { id: number; verdict: "pending" | "done" | "not_done" } | null = null;
  private pauseCounter = 0;

  constructor(config: SmartEndMonitorConfig) {
    this.predict = config.predict;
    this.onFailure = config.onFailure;
    this.onVerdict = config.onVerdict;
    this.pauseMs = config.pauseMs ?? SMART_END_PAUSE_MS;
    this.backstopMs = config.backstopMs ?? SMART_END_BACKSTOP_MS;
    this.threshold = config.threshold ?? DONE_PROBABILITY;
    this.fallbackSilenceMs = config.fallbackSilenceMs ?? DEFAULT_FALLBACK_SILENCE_MS;
  }

  get hasFailed(): boolean {
    return this.failed;
  }

  pushAudio(window: Float32Array): void {
    const size = this.ring.length;
    if (window.length >= size) {
      this.ring.set(window.subarray(window.length - size));
    } else {
      const start = this.total % size;
      const firstPart = Math.min(window.length, size - start);
      this.ring.set(window.subarray(0, firstPart), start);
      if (firstPart < window.length) this.ring.set(window.subarray(firstPart), 0);
    }
    this.total += window.length;
  }

  /** The VAD just noticed sound: the audio of this turn starts a moment before. */
  markTurnStart(): void {
    const leadIn = Math.round((LEAD_IN_MS / 1000) * SMART_TURN_SAMPLE_RATE);
    this.turnStartTotal = Math.max(0, this.total - leadIn);
  }

  /** Sound came back after a pause. */
  cancelPause(): void {
    this.pause = null;
  }

  /** The turn is over (or the VAD was reset): forget the pause. */
  reset(): void {
    this.pause = null;
  }

  /**
   * @param quietMs how long the speaker has been quiet.
   * @returns "stop" when the turn is finished, "wait" otherwise.
   */
  step(quietMs: number): "stop" | "wait" {
    if (this.failed) {
      return quietMs >= this.fallbackSilenceMs ? "stop" : "wait";
    }
    if (quietMs >= this.backstopMs) return "stop";
    if (this.pause === null) {
      if (quietMs < this.pauseMs) return "wait";
      void this.askSmartTurn();
    }
    return this.pause?.verdict === "done" ? "stop" : "wait";
  }

  /** Starts synchronously (the audio is copied before the next window); the answer lands later. */
  private async askSmartTurn(): Promise<void> {
    const pause = {
      id: ++this.pauseCounter,
      verdict: "pending" as "pending" | "done" | "not_done",
    };
    this.pause = pause;
    const size = this.ring.length;
    const available = Math.min(this.total, size);
    const wanted = Math.min(available, this.total - this.turnStartTotal);
    const snapshot = new Float32Array(wanted);
    // The ring is circular: copy the last `wanted` samples in order.
    const end = this.total % size;
    const begin = (end - wanted + size) % size;
    if (begin < end || wanted === 0) {
      snapshot.set(this.ring.subarray(begin, begin + wanted));
    } else {
      snapshot.set(this.ring.subarray(begin), 0);
      snapshot.set(this.ring.subarray(0, end), size - begin);
    }
    let probability: number;
    try {
      probability = await this.predict(snapshot);
    } catch (error) {
      if (!this.failed) {
        this.failed = true;
        this.onFailure?.(error);
      }
      return;
    }
    // Sound may have resumed (and a new pause begun) while the model ran.
    if (this.pause?.id !== pause.id) return;
    const done = probability > this.threshold;
    pause.verdict = done ? "done" : "not_done";
    this.onVerdict?.({
      probability,
      done,
      audioMs: Math.round((wanted / SMART_TURN_SAMPLE_RATE) * 1000),
    });
  }
}
