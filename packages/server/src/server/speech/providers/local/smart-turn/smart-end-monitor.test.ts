import { describe, expect, it } from "vitest";

import { SmartEndMonitor, type SmartEndMonitorConfig } from "./smart-end-monitor.js";

const SR = 16000;

interface Call {
  samples: Float32Array;
  resolve(probability: number): void;
  reject(error: unknown): void;
}

function setup(config: Partial<SmartEndMonitorConfig> = {}) {
  const calls: Call[] = [];
  const failures: unknown[] = [];
  const monitor = new SmartEndMonitor({
    predict: (samples) =>
      new Promise<number>((resolve, reject) => calls.push({ samples, resolve, reject })),
    onFailure: (error) => failures.push(error),
    ...config,
  });
  return { monitor, calls, failures };
}

/** Pushes `ms` of audio whose samples are all `value`. */
function push(monitor: SmartEndMonitor, ms: number, value: number): void {
  monitor.pushAudio(new Float32Array(Math.round((ms / 1000) * SR)).fill(value));
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("SmartEndMonitor", () => {
  it("waits until the pause is long enough before asking the model", () => {
    const { monitor, calls } = setup();
    expect(monitor.step(100)).toBe("wait");
    expect(monitor.step(299)).toBe("wait");
    expect(calls).toHaveLength(0);
    expect(monitor.step(300)).toBe("wait");
    expect(calls).toHaveLength(1);
    // The same pause is asked once.
    monitor.step(340);
    monitor.step(380);
    expect(calls).toHaveLength(1);
  });

  it("stops as soon as the model says the speaker is done", async () => {
    const { monitor, calls } = setup();
    monitor.step(300);
    expect(monitor.step(332)).toBe("wait");
    calls[0].resolve(0.93);
    await settle();
    expect(monitor.step(364)).toBe("stop");
  });

  it("keeps waiting while the model says not done, and stops at the backstop", async () => {
    const { monitor, calls } = setup();
    monitor.step(300);
    calls[0].resolve(0.12);
    await settle();
    expect(monitor.step(1000)).toBe("wait");
    expect(monitor.step(2499)).toBe("wait");
    expect(monitor.step(2500)).toBe("stop");
  });

  it("stops at the backstop even if the model never answers", () => {
    const { monitor } = setup();
    monitor.step(300);
    expect(monitor.step(2499)).toBe("wait");
    expect(monitor.step(2500)).toBe("stop");
  });

  it("ignores an answer that lands after the speaker started again", async () => {
    const { monitor, calls } = setup();
    monitor.step(300);
    monitor.cancelPause();
    calls[0].resolve(0.99);
    await settle();
    // A new pause asks again; the stale "done" must not end it.
    expect(monitor.step(300)).toBe("wait");
    expect(calls).toHaveLength(2);
    expect(monitor.step(332)).toBe("wait");
    calls[1].resolve(0.1);
    await settle();
    expect(monitor.step(364)).toBe("wait");
  });

  it("uses the threshold and the pause and backstop it was given", async () => {
    const { monitor, calls } = setup({ pauseMs: 500, backstopMs: 1500, threshold: 0.8 });
    expect(monitor.step(499)).toBe("wait");
    expect(calls).toHaveLength(0);
    monitor.step(500);
    calls[0].resolve(0.7);
    await settle();
    expect(monitor.step(600)).toBe("wait");
    expect(monitor.step(1500)).toBe("stop");
  });

  it("falls back to the plain silence rule once the model fails, and reports it once", async () => {
    const { monitor, calls, failures } = setup({ fallbackSilenceMs: 1000 });
    monitor.step(300);
    calls[0].reject(new Error("boom"));
    await settle();
    expect(failures).toHaveLength(1);
    expect(monitor.hasFailed).toBe(true);
    expect(monitor.step(900)).toBe("wait");
    expect(monitor.step(1000)).toBe("stop");
    monitor.cancelPause();
    monitor.step(2000);
    expect(calls).toHaveLength(1);
    expect(failures).toHaveLength(1);
  });

  it("hands the model the audio of the turn only, from just before its first sound", () => {
    const { monitor, calls } = setup();
    push(monitor, 2000, 0.1); // earlier noise
    monitor.markTurnStart();
    push(monitor, 1000, 0.5); // the turn
    monitor.step(300);
    const { samples } = calls[0];
    // 300 ms lead-in + 1 s of turn.
    expect(samples.length).toBe(Math.round(1.3 * SR));
    expect(samples[0]).toBeCloseTo(0.1);
    expect(samples[samples.length - 1]).toBeCloseTo(0.5);
  });

  it("hands the model only the last 8 seconds, in order, across ring wrap-around", () => {
    const { monitor, calls } = setup();
    monitor.markTurnStart();
    // 10 s ramp, pushed in odd-sized pieces so the ring wraps mid-window.
    const total = 10 * SR;
    const ramp = new Float32Array(total);
    for (let i = 0; i < total; i++) ramp[i] = i / total;
    for (let i = 0; i < total; i += 7001)
      monitor.pushAudio(ramp.subarray(i, Math.min(total, i + 7001)));
    monitor.step(300);
    const { samples } = calls[0];
    expect(samples.length).toBe(8 * SR);
    expect(samples[0]).toBeCloseTo(ramp[total - 8 * SR], 6);
    expect(samples[samples.length - 1]).toBeCloseTo(ramp[total - 1], 6);
    for (let i = 1; i < samples.length; i++) {
      if (samples[i] <= samples[i - 1]) throw new Error(`out of order at ${i}`);
    }
  });
});
