import { useEffect, useLayoutEffect } from "react";
import { AppState } from "react-native";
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
let isHostsWaitOn = true;
let stopHostsWait = () => {};
const hostsWait = new Promise<void>((resolve) => {
  stopHostsWait = resolve;
});
let endLaunch = () => {};
const launchEnd = new Promise<void>((resolve) => {
  endLaunch = resolve;
});
let releaseLaunch: (() => void) | null = null;

/** Android can start the app for a push, with no window. What waits for a screen counts from the window. */
function afterWindow(callback: () => void, ms: number): void {
  if (AppState.currentState === "active") {
    setTimeout(callback, ms);
    return;
  }
  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    subscription.remove();
    setTimeout(callback, ms);
  });
}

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
        requestAnimationFrame(() => {
          endLaunch();
          letHostsIn();
        });
      },
      afterNextFrame: (callback) => {
        requestAnimationFrame(() => callback());
      },
      startTimer: (callback, ms) => {
        afterWindow(callback, ms);
      },
    },
    { capMs: CAP_MS },
  );
  releaseLaunch = controller.hold();
  afterWindow(letHostsIn, HOSTS_WAIT_CAP_MS);
}

/**
 * What a host sends waits for this at a launch: the first screen, drawn from what the phone has
 * saved. The phone parses that data on the thread that builds the screen, so data in between makes
 * the screen late. Null once it is drawn, or when that screen needs a host after all.
 */
export function untilSavedScreenShown(): Promise<void> | null {
  return isNative && controller && isHostsWaitOn ? hostsWait : null;
}

/** Ends the wait of `untilSavedScreenShown`: only a host has what this start is for. */
export function letHostsIn(): void {
  isHostsWaitOn = false;
  stopHostsWait();
}

/** Settles once the launch surface has left, so the first screen is there and nothing of it waits. */
function whenLaunchDone(): Promise<void> {
  return controller ? launchEnd : Promise.resolve();
}

// After the first screen, what he cannot see yet is built this much later.
const HIDDEN_SCREENS_DELAY_MS = 300;

// A host that never answers holds the hidden screens no longer than this.
const HOST_ANSWER_CAP_MS = 5_000;

let openHostAnswers = 0;
const hostAnswerListeners = new Set<() => void>();

function changeOpenHostAnswers(by: 1 | -1): void {
  openHostAnswers += by;
  for (const listener of hostAnswerListeners) listener();
}

/**
 * While `active`, the first screen may still turn into something else once its host answers, such
 * as the notice of an archived workspace. Hidden screens wait: they are built in one piece, and the
 * answer would wait behind them.
 */
export function useFirstScreenAwaitsHost(active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return;
    changeOpenHostAnswers(1);
    return () => changeOpenHostAnswers(-1);
  }, [active]);
}

/** Calls back once hidden screens may be built. Returns a function that calls it off. */
export function onHiddenScreensDue(callback: () => void): () => void {
  let isOff = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    if (openHostAnswers === 0) timer = setTimeout(callback, HIDDEN_SCREENS_DELAY_MS);
  };
  const start = () => {
    if (isOff) return;
    schedule();
    hostAnswerListeners.add(schedule);
    cap = setTimeout(callback, HOST_ANSWER_CAP_MS);
  };
  void whenLaunchDone().then(start);
  return () => {
    isOff = true;
    clearTimeout(timer);
    clearTimeout(cap);
    hostAnswerListeners.delete(schedule);
  };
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
