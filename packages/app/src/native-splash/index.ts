import { useEffect, useLayoutEffect } from "react";
import { isNative } from "@/constants/platform";
import { createNativeSplashController, type NativeSplashController } from "./internal/controller";
import { launchSurface } from "./internal/launch-surface";

export { LaunchScreen } from "./internal/launch-surface";

// Guards against a screen that never releases its hold. A slow device places the first
// conversation 2-4 s after the JS entry, so a shorter cap cuts in before it paints.
const CAP_MS = 5_000;

// The hosts wait no longer than this for the saved screen, whatever holds it up.
const HOSTS_WAIT_CAP_MS = 2_000;

let controller: NativeSplashController | null = null;
const savedScreen = Promise.withResolvers<void>();
let releaseLaunch: (() => void) | null = null;

/**
 * Call once at the JS entry. The launch surface (the native splash, or on Android the
 * `LaunchScreen` that replaces it) then covers the app until the root navigator has committed its
 * first screen and no screen holds it, and leaves from here alone.
 */
export function keepNativeSplash(): void {
  if (controller) return;
  launchSurface.keep();
  controller = createNativeSplashController(
    {
      hide: () => {
        launchSurface.leave();
        requestAnimationFrame(() => savedScreen.resolve());
      },
      afterNextFrame: (callback) => {
        requestAnimationFrame(() => callback());
      },
      startTimer: (callback, ms) => {
        setTimeout(callback, ms);
      },
    },
    { capMs: CAP_MS },
  );
  releaseLaunch = controller.hold();
  setTimeout(savedScreen.resolve, HOSTS_WAIT_CAP_MS);
}

/**
 * Settles once the first screen is drawn from what the phone has saved, or once that screen needs a
 * host after all. A phone parses the hosts' answers on the thread that builds that screen, so work
 * for later, like those answers, waits for it.
 */
export function whenSavedScreenShown(): Promise<void> {
  return isNative && controller ? savedScreen.promise : Promise.resolve();
}

/** For a first screen with nothing saved to show: ends the wait of `whenSavedScreenShown`. */
export function useSavedScreenNeedsHost(needed: boolean): void {
  useEffect(() => {
    if (needed) savedScreen.resolve();
  }, [needed]);
}

/** The root navigator's first commit ends the launch hold. Screens committed with it hold first. */
export function useNativeSplashLaunchCommit(): void {
  useEffect(() => {
    releaseLaunch?.();
    releaseLaunch = null;
  }, []);
}

/** Keeps the launch surface up while `active`, for a screen that has nothing to show yet. */
export function useNativeSplashHold(active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return;
    return controller?.hold();
  }, [active]);
}
