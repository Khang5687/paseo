import { createReplayBuffer } from "./replay-buffer";
import type { WakeWordDetector, WakeWordDetectorHit } from "./wake-word-detector-types";

/**
 * Where the replay starts, relative to the end of the frame that fired. The detector fires about
 * 360 ms after "Jarvis" ends (median), and people barely pause before the command, so the replay
 * starts before the hit. Earlier keeps "-vis" in the transcript (Parakeet hears it as a word, such
 * as "Service"); later cuts the command's first word. Measured on 96 "Hey Jarvis, <command>"
 * clips with the daemon's Parakeet STT (docs/realtime-voice.md, "Hey Jarvis").
 */
export const WAKE_WORD_REPLAY_OFFSET_MS = -160;
// Covers the replay offset plus a slow phone's scoring lag.
const REPLAY_CAP_MS = 3000;
// After a hit, the daemon's "asleep" may still be in flight. Ignore it this long, or until the
// daemon reports any awake state, so the command after the wake word is not held back.
const WAKE_CONFIRM_MS = 3000;

export interface WakeWordControllerDeps {
  detector: WakeWordDetector;
  /** Tell the daemon to open the mic (`voice.wake`); it also stops the agent's voice. */
  wake(): void;
  /** Send held audio the way a capture chunk is sent. */
  send(pcm: Uint8Array): void;
  /**
   * The detector failed and is off until voice stops or mutes; the mic keeps working and a tap
   * still wakes it. Tell the daemon (`voice.wake_error`).
   */
  reportError(message: string): void;
  now?(): number;
}

export interface WakeWordController {
  /** Run the detector: voice on, the switch on, and a host with the mic flow. */
  setEnabled(enabled: boolean, threshold: number): Promise<void>;
  /** The daemon's mic sleeps (asleep, waiting for the wake word): hold audio, send nothing. */
  setHolding(holding: boolean): void;
  /** Every capture chunk. True when held here; false when the caller sends it as usual. */
  handleCapture(pcm: Uint8Array): boolean;
  dispose(): void;
}

export function createWakeWordController(deps: WakeWordControllerDeps): WakeWordController {
  const now = deps.now ?? Date.now;
  const replay = createReplayBuffer(REPLAY_CAP_MS);
  let enabled = false;
  let threshold = 0;
  let daemonHolding = false;
  let wokeAt: number | null = null;
  let generation = 0;
  // A failed detector stays off until it is turned off, so one broken model is one report, not
  // one per voice state change.
  let failed = false;

  function holding(): boolean {
    if (!daemonHolding) return false;
    return wokeAt === null || now() - wokeAt > WAKE_CONFIRM_MS;
  }

  function onHit(hit: WakeWordDetectorHit): void {
    const wasHolding = holding();
    wokeAt = now();
    deps.wake();
    if (!wasHolding) {
      replay.clear();
      return;
    }
    const pcm = replay.take(Math.max(0, hit.lagMs - WAKE_WORD_REPLAY_OFFSET_MS));
    replay.clear();
    if (pcm.byteLength > 0) deps.send(pcm);
  }

  function onError(run: number, message: string): void {
    if (run !== generation || failed) return;
    failed = true;
    enabled = false;
    deps.detector.stop();
    replay.clear();
    deps.reportError(message);
  }

  return {
    async setEnabled(next, nextThreshold) {
      const thresholdChanged = nextThreshold !== threshold;
      threshold = nextThreshold;
      if (!next) failed = false;
      if (next && failed) return;
      if (next === enabled) {
        if (enabled && thresholdChanged) deps.detector.setThreshold(threshold);
        return;
      }
      enabled = next;
      const run = ++generation;
      if (!enabled) {
        deps.detector.stop();
        replay.clear();
        return;
      }
      const started = await deps.detector.start({
        threshold,
        onHit,
        onError: (message) => onError(run, message),
      });
      if (run !== generation) return;
      if (!started) enabled = false;
    },
    setHolding(next) {
      daemonHolding = next;
      // Any awake state confirms the wake; a later "asleep" holds again.
      if (!next) wokeAt = null;
      if (!holding()) replay.clear();
    },
    handleCapture(pcm) {
      if (enabled) deps.detector.feed(pcm);
      if (!holding()) return false;
      // Without a detector nothing can replay it: drop it, the daemon would drop it too.
      if (enabled) replay.hold(pcm);
      return true;
    },
    dispose() {
      generation += 1;
      enabled = false;
      deps.detector.stop();
      replay.clear();
    },
  };
}
