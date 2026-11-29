import { describe, expect, it } from "vitest";
import { createWakeWordController, WAKE_WORD_REPLAY_OFFSET_MS } from "./wake-word-controller";
import type { WakeWordDetector, WakeWordDetectorOptions } from "./wake-word-detector-types";

const BYTES_PER_MS = 32;

function pcmOfMs(ms: number, fill: number): Uint8Array {
  return new Uint8Array(ms * BYTES_PER_MS).fill(fill);
}

function setup(options: { starts?: boolean } = {}) {
  let detectorOptions: WakeWordDetectorOptions | null = null;
  const fed: Uint8Array[] = [];
  const sent: Uint8Array[] = [];
  let wakes = 0;
  let clock = 0;
  const detector: WakeWordDetector = {
    async start(next) {
      detectorOptions = next;
      return options.starts ?? true;
    },
    stop() {
      detectorOptions = null;
    },
    feed(pcm) {
      fed.push(pcm);
    },
    setThreshold() {},
  };
  const controller = createWakeWordController({
    detector,
    wake: () => {
      wakes += 1;
    },
    send: (pcm) => sent.push(pcm),
    now: () => clock,
  });
  return {
    controller,
    fed,
    sent,
    wakes: () => wakes,
    hit: (lagMs: number) => detectorOptions!.onHit({ score: 0.9, lagMs }),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("wake word controller", () => {
  it("sends nothing while the daemon's mic sleeps, but keeps listening for the wake word", async () => {
    const t = setup();
    await t.controller.setEnabled(true, 0.3);
    t.controller.setHolding(true);

    expect(t.controller.handleCapture(pcmOfMs(500, 1))).toBe(true);
    expect(t.sent).toHaveLength(0);
    expect(t.fed).toHaveLength(1);
  });

  it("on a hit wakes the daemon and replays from just before the hit, so the command's start is kept", async () => {
    const t = setup();
    await t.controller.setEnabled(true, 0.3);
    t.controller.setHolding(true);
    t.controller.handleCapture(pcmOfMs(1000, 1)); // "Hey Jarvis" and the frame that fired
    t.controller.handleCapture(pcmOfMs(300, 2)); // captured while the detector scored

    t.hit(300);

    expect(t.wakes()).toBe(1);
    expect(t.sent).toHaveLength(1);
    const replayed = t.sent[0];
    const beforeHitMs = -WAKE_WORD_REPLAY_OFFSET_MS;
    expect(replayed.byteLength).toBe((300 + beforeHitMs) * BYTES_PER_MS);
    expect(replayed.subarray(0, beforeHitMs * BYTES_PER_MS).every((byte) => byte === 1)).toBe(
      true,
    );
    expect(replayed.subarray(beforeHitMs * BYTES_PER_MS).every((byte) => byte === 2)).toBe(true);
    // The command keeps streaming even though the daemon still says "asleep".
    expect(t.controller.handleCapture(pcmOfMs(100, 3))).toBe(false);
  });

  it("holds again when the daemon goes back to sleep after the wake", async () => {
    const t = setup();
    await t.controller.setEnabled(true, 0.3);
    t.controller.setHolding(true);
    t.hit(0);
    t.controller.setHolding(false); // daemon: listening
    t.controller.setHolding(true); // daemon: the message went out, asleep again

    expect(t.controller.handleCapture(pcmOfMs(100, 1))).toBe(true);
  });

  it("stops ignoring a stale asleep once the wake goes unconfirmed", async () => {
    const t = setup();
    await t.controller.setEnabled(true, 0.3);
    t.controller.setHolding(true);
    t.hit(0);
    t.advance(5000);

    expect(t.controller.handleCapture(pcmOfMs(100, 1))).toBe(true);
  });

  it("while the agent speaks, a hit wakes the daemon and the audio streams as usual", async () => {
    const t = setup();
    await t.controller.setEnabled(true, 0.3);

    expect(t.controller.handleCapture(pcmOfMs(100, 1))).toBe(false);
    t.hit(100);

    expect(t.wakes()).toBe(1);
    expect(t.sent).toHaveLength(0);
  });

  it("does not run the detector when it cannot start", async () => {
    const t = setup({ starts: false });
    await t.controller.setEnabled(true, 0.3);
    t.controller.handleCapture(pcmOfMs(100, 1));

    expect(t.fed).toHaveLength(0);
  });
});
