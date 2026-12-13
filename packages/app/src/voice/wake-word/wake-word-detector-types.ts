export interface WakeWordDetectorHit {
  score: number;
  /**
   * Audio captured after the frame that fired, by the time the hit was reported. The replay
   * skips it from the end, so it starts where the wake word ended.
   */
  lagMs: number;
}

export interface WakeWordDetectorOptions {
  threshold: number;
  onHit(hit: WakeWordDetectorHit): void;
}

/**
 * "Hey Jarvis" on this device. It hears the voice capture itself: native taps it inside the
 * audio module, web scores the chunks passed to `feed`.
 */
export interface WakeWordDetector {
  /** Loads the models the first time. False when this platform or binary cannot run it. */
  start(options: WakeWordDetectorOptions): Promise<boolean>;
  stop(): void;
  /** Capture PCM16 mono 16 kHz. Ignored on native, where the audio module feeds the detector. */
  feed(pcm: Uint8Array): void;
  setThreshold(threshold: number): void;
}
