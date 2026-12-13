import type pino from "pino";

/** Smart end-of-talk's call on one pause: `done` ends the turn. */
export interface SmartEndVerdict {
  probability: number;
  done: boolean;
  audioMs: number;
}

export interface TurnDetectionSession {
  /**
   * Required PCM16LE sample rate for `appendPcm16()`.
   * Callers are responsible for resampling before appending.
   */
  requiredSampleRate: number;

  connect(): Promise<void>;
  appendPcm16(pcm16le: Buffer): void;
  flush(): void;
  reset(): void;
  /**
   * How long sound must last before it counts as speech; `null` restores the session default.
   * Short command words ("over", "cancel") are shorter than the default. Optional: a provider
   * without it keeps its own rule.
   */
  setSpeechConfirmMs?(ms: number | null): void;
  /**
   * Smart end-of-talk: end a turn when a model says the speaker is done, instead of after a fixed
   * silence. Optional: a provider without it keeps its fixed rule.
   */
  setSmartEnd?(enabled: boolean): void;
  close(): void;

  on(event: "speech_started", handler: () => void): unknown;
  on(event: "speech_stopped", handler: () => void): unknown;
  on(event: "error", handler: (err: unknown) => void): unknown;
  /** Smart end-of-talk judged a pause. Only sessions with `setSmartEnd` emit it. */
  on(event: "smart_end_verdict", handler: (verdict: SmartEndVerdict) => void): unknown;
}

export interface TurnDetectionProvider {
  id: "openai" | "local" | (string & {});
  createSession(params: { logger: pino.Logger }): TurnDetectionSession;
}
