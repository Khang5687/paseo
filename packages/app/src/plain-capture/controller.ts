import type { DesktopCleanShotOpenResult } from "@/desktop/host";

/** How long CleanShot gets to take focus before any return of focus counts as the end. */
export const CLEANSHOT_FOCUS_GRACE_MS = 2_000;
/** The art always comes back after this long, whatever the window did. */
export const PLAIN_CAPTURE_TIMEOUT_MS = 60_000;

export type PlainCaptureFailure = "not-found" | "failed";

export interface PlainCaptureDeps {
  setArtHidden(hidden: boolean): void;
  /** Resolves once a frame without the art has been painted. */
  waitForPaint(): Promise<void>;
  openCleanShot(): Promise<DesktopCleanShotOpenResult>;
  /** Calls `listener(false)` when the window loses focus and `listener(true)` when it gets it back. */
  subscribeWindowFocus(listener: (focused: boolean) => void): () => void;
  onFailure(failure: PlainCaptureFailure): void;
}

export interface PlainCaptureController {
  /** Starts a capture, or cancels the one in progress and brings the art back. */
  toggle(): Promise<void>;
  isActive(): boolean;
  dispose(): void;
}

interface Capture {
  /** CleanShot took focus from the window. */
  blurred: boolean;
  /** The grace ran out with no blur: the next focus ends the capture even without one. */
  focusEnds: boolean;
  cleanups: Array<() => void>;
}

/**
 * Hides the skin art, opens CleanShot's area picker, and shows the art again when the capture is
 * done. CleanShot has no callback, so "done" is the window losing focus to CleanShot's overlay and
 * then getting it back. A safety timeout, a second toggle, and a failed open also end it.
 */
export function createPlainCaptureController(deps: PlainCaptureDeps): PlainCaptureController {
  let capture: Capture | null = null;

  function end(target: Capture): void {
    if (capture !== target) return;
    capture = null;
    for (const cleanup of target.cleanups) cleanup();
    deps.setArtHidden(false);
  }

  async function start(): Promise<void> {
    const current: Capture = { blurred: false, focusEnds: false, cleanups: [] };
    capture = current;
    deps.setArtHidden(true);
    await deps.waitForPaint();
    if (capture !== current) return;

    // Listen before opening: CleanShot can take focus before the open call returns.
    current.cleanups.push(
      deps.subscribeWindowFocus((focused) => {
        if (!focused) {
          current.blurred = true;
          return;
        }
        if (current.blurred || current.focusEnds) end(current);
      }),
    );
    const timeout = setTimeout(() => end(current), PLAIN_CAPTURE_TIMEOUT_MS);
    current.cleanups.push(() => clearTimeout(timeout));

    let result: DesktopCleanShotOpenResult;
    try {
      result = await deps.openCleanShot();
    } catch (error) {
      result = {
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (capture !== current) return;
    if (result.status !== "opened") {
      end(current);
      deps.onFailure(result.status);
      return;
    }

    const grace = setTimeout(() => {
      if (!current.blurred) current.focusEnds = true;
    }, CLEANSHOT_FOCUS_GRACE_MS);
    current.cleanups.push(() => clearTimeout(grace));
  }

  return {
    toggle() {
      if (capture) {
        end(capture);
        return Promise.resolve();
      }
      return start();
    },
    isActive: () => capture !== null,
    dispose() {
      if (capture) end(capture);
    },
  };
}
