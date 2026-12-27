import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSyncedLoaderStepTicker } from "./step-ticker";

interface PublishedStep {
  step: number;
  atMs: number;
}

function startRecordingTicker() {
  const published: PublishedStep[] = [];
  const ticker = createSyncedLoaderStepTicker((step) => {
    published.push({ step, atMs: Date.now() });
  });
  return { ticker, published };
}

describe("synced loader step ticker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("wakes once per step, six times a cycle", () => {
    const { ticker, published } = startRecordingTicker();

    const stop = ticker.run();
    vi.advanceTimersByTime(999);
    stop();

    expect(published).toEqual([
      { step: 0, atMs: 0 },
      { step: 1, atMs: 167 },
      { step: 2, atMs: 334 },
      { step: 3, atMs: 500 },
      { step: 4, atMs: 667 },
      { step: 5, atMs: 834 },
    ]);
  });

  test("holds its step while no loader runs and continues from it", () => {
    const { ticker, published } = startRecordingTicker();

    const stop = ticker.run();
    vi.advanceTimersByTime(400);
    stop();
    vi.advanceTimersByTime(10_000);
    const stopAgain = ticker.run();
    vi.advanceTimersByTime(105);
    stopAgain();

    // Stopped 67 ms into step 2, so step 3 comes 100 ms after the loader runs again.
    expect(published).toEqual([
      { step: 0, atMs: 0 },
      { step: 1, atMs: 167 },
      { step: 2, atMs: 334 },
      { step: 2, atMs: 10_400 },
      { step: 3, atMs: 10_500 },
    ]);
  });

  test("catches up after a late wake-up instead of drifting", () => {
    const { ticker, published } = startRecordingTicker();

    const stop = ticker.run();
    // The thread is busy for 400 ms, so the wake-up due at 167 ms happens at 567 ms.
    vi.setSystemTime(400);
    vi.advanceTimersByTime(167);
    vi.advanceTimersByTime(100);
    stop();

    expect(published).toEqual([
      { step: 0, atMs: 0 },
      { step: 3, atMs: 567 },
      { step: 4, atMs: 667 },
    ]);
  });

  test("keeps one timer for every loader and stops with the last one", () => {
    const { ticker, published } = startRecordingTicker();

    const stopFirst = ticker.run();
    const stopSecond = ticker.run();
    vi.advanceTimersByTime(167);
    expect(published.map((entry) => entry.step)).toEqual([0, 1]);
    expect(vi.getTimerCount()).toBe(1);

    stopFirst();
    vi.advanceTimersByTime(167);
    expect(published.map((entry) => entry.step)).toEqual([0, 1, 2]);

    stopSecond();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(published.map((entry) => entry.step)).toEqual([0, 1, 2]);
  });
});
