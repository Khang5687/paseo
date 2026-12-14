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
  /**
   * The models failed to load or scoring threw: the detector is off. Called at most once per
   * start; `start` resolving false for a load failure calls it first.
   */
  onError(message: string): void;
}

/**
 * "Hey Jarvis" on this device. It hears the voice capture itself: native taps it inside the
 * audio module, web scores the chunks passed to `feed`.
 */
export interface WakeWordDetector {
  /** Loads the models the first time. False when this platform or binary cannot run it, or they fail to load. */
  start(options: WakeWordDetectorOptions): Promise<boolean>;
  stop(): void;
  /** Capture PCM16 mono 16 kHz. Ignored on native, where the audio module feeds the detector. */
  feed(pcm: Uint8Array): void;
  setThreshold(threshold: number): void;
}
