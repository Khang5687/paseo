import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopCleanShotOpenResult } from "@/desktop/host";
import {
  CLEANSHOT_FOCUS_GRACE_MS,
  createPlainCaptureController,
  PLAIN_CAPTURE_TIMEOUT_MS,
  type PlainCaptureFailure,
} from "./controller";

/** A fake window and CleanShot: records the art, the open calls and the failures. */
function createHarness(openResult: () => Promise<DesktopCleanShotOpenResult>) {
  const art: boolean[] = [];
  const failures: PlainCaptureFailure[] = [];
  const focusListeners = new Set<(focused: boolean) => void>();
  let paint: (() => void) | null = null;
  const openCleanShot = vi.fn(openResult);
  const controller = createPlainCaptureController({
    setArtHidden: (hidden) => art.push(hidden),
    waitForPaint: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      paint = resolve;
      return promise;
    },
    openCleanShot,
    subscribeWindowFocus: (listener) => {
      focusListeners.add(listener);
      return () => focusListeners.delete(listener);
    },
    onFailure: (failure) => failures.push(failure),
  });
  return {
    controller,
    openCleanShot,
    failures,
    /** The art is hidden right now. */
    artHidden: () => art.at(-1) === true,
    art,
    async paintFrame() {
      paint?.();
      paint = null;
      await Promise.resolve();
      await Promise.resolve();
    },
    focus(focused: boolean) {
      for (const listener of focusListeners) listener(focused);
    },
    listenerCount: () => focusListeners.size,
  };
}

const opened = async (): Promise<DesktopCleanShotOpenResult> => ({ status: "opened" });

/** Starts a capture and lets it run through the painted frame and the open call. */
async function startCapture(harness: ReturnType<typeof createHarness>) {
  const started = harness.controller.toggle();
  await harness.paintFrame();
  await started;
}

describe("plain capture controller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides the art and opens CleanShot only after a painted frame", async () => {
    const harness = createHarness(opened);

    const started = harness.controller.toggle();

    expect(harness.artHidden()).toBe(true);
    expect(harness.openCleanShot).not.toHaveBeenCalled();

    await harness.paintFrame();
    await started;

    expect(harness.openCleanShot).toHaveBeenCalledTimes(1);
    expect(harness.artHidden()).toBe(true);
  });

  it("brings the art back when the window loses focus to CleanShot and gets it back", async () => {
    const harness = createHarness(opened);
    await startCapture(harness);

    harness.focus(false);
    expect(harness.artHidden()).toBe(true);

    harness.focus(true);
    expect(harness.artHidden()).toBe(false);
    expect(harness.controller.isActive()).toBe(false);
    expect(harness.listenerCount()).toBe(0);
  });

  it("counts a blur that comes before the open call returns", async () => {
    const open = Promise.withResolvers<DesktopCleanShotOpenResult>();
    const harness = createHarness(() => open.promise);
    const started = harness.controller.toggle();
    await harness.paintFrame();

    harness.focus(false);
    open.resolve({ status: "opened" });
    await started;
    harness.focus(true);

    expect(harness.artHidden()).toBe(false);
  });

  it("keeps the art off while CleanShot holds focus, then restores it on the safety timeout", async () => {
    const harness = createHarness(opened);
    await startCapture(harness);
    harness.focus(false);

    vi.advanceTimersByTime(PLAIN_CAPTURE_TIMEOUT_MS - 1);
    expect(harness.artHidden()).toBe(true);

    vi.advanceTimersByTime(1);
    expect(harness.artHidden()).toBe(false);
    expect(harness.controller.isActive()).toBe(false);
  });

  it("restores on the timeout when CleanShot never takes focus", async () => {
    const harness = createHarness(opened);
    await startCapture(harness);

    vi.advanceTimersByTime(CLEANSHOT_FOCUS_GRACE_MS);
    expect(harness.artHidden()).toBe(true);

    vi.advanceTimersByTime(PLAIN_CAPTURE_TIMEOUT_MS - CLEANSHOT_FOCUS_GRACE_MS);
    expect(harness.artHidden()).toBe(false);
  });

  it("ignores a focus without a blur during the grace, and takes one after it", async () => {
    const harness = createHarness(opened);
    await startCapture(harness);

    harness.focus(true);
    expect(harness.artHidden()).toBe(true);

    vi.advanceTimersByTime(CLEANSHOT_FOCUS_GRACE_MS);
    harness.focus(true);
    expect(harness.artHidden()).toBe(false);
  });

  it("brings the art back at once and reports CleanShot missing", async () => {
    const harness = createHarness(async () => ({ status: "not-found" }));
    await startCapture(harness);

    expect(harness.art).toEqual([true, false]);
    expect(harness.failures).toEqual(["not-found"]);
    expect(harness.controller.isActive()).toBe(false);
  });

  it("brings the art back and reports a failure when the open call throws", async () => {
    const harness = createHarness(async () => {
      throw new Error("bridge gone");
    });
    await startCapture(harness);

    expect(harness.art).toEqual([true, false]);
    expect(harness.failures).toEqual(["failed"]);
  });

  it("cancels on a second press and brings the art back", async () => {
    const harness = createHarness(opened);
    await startCapture(harness);

    await harness.controller.toggle();

    expect(harness.art).toEqual([true, false]);
    expect(harness.controller.isActive()).toBe(false);
    expect(harness.listenerCount()).toBe(0);

    vi.advanceTimersByTime(PLAIN_CAPTURE_TIMEOUT_MS);
    expect(harness.art).toEqual([true, false]);
  });

  it("cancels a press made before the frame painted without opening CleanShot", async () => {
    const harness = createHarness(opened);
    const started = harness.controller.toggle();

    await harness.controller.toggle();
    await harness.paintFrame();
    await started;

    expect(harness.art).toEqual([true, false]);
    expect(harness.openCleanShot).not.toHaveBeenCalled();
  });

  it("starts a new capture on the press after one ended", async () => {
    const harness = createHarness(opened);
    await startCapture(harness);
    harness.focus(false);
    harness.focus(true);

    await startCapture(harness);

    expect(harness.art).toEqual([true, false, true]);
    expect(harness.openCleanShot).toHaveBeenCalledTimes(2);
  });
});
