import { useLayoutEffect, useRef, type RefObject } from "react";
import type { View } from "react-native";
import { isAppBehind, subscribeToAppBehind } from "@/desktop/app-behind/state";
import { INDICATOR_STEP_MS, STEP_GRID_ORIGIN_MS } from "./steps";

export interface IndicatorLoop {
  /** One cycle. Keep the array's identity stable: a new array restarts the loop. */
  keyframes: Keyframe[];
  durationMs: number;
  /**
   * `shared` puts every instance at the same point of the cycle, wherever and whenever it mounted:
   * the loop counts from the step grid's origin instead of from its own start. `own` starts
   * the cycle at the last even step of the indicator step grid, so a stepped loop turns over with
   * every other, also when it holds each position for two steps; see `steps.ts`.
   */
  phase: "shared" | "own";
  /**
   * The place in the cycle to stand still at behind another app, for a loop that would look wrong at
   * some of its places, such as one that fades. Any other stands where it is.
   */
  standsAtMs?: number;
}

/** How many steps the script goes on with the loops after the last words, before it lets go. */
const STEPS_AFTER_WORDS = 15;

// The start of the step of the indicator step grid the document timeline is in now.
function currentStepStartMs(): number {
  const sinceOrigin = Number(document.timeline.currentTime ?? 0) - STEP_GRID_ORIGIN_MS;
  // Of every second step, so that loops that hold each position for two turn over together too.
  const pairMs = 2 * INDICATOR_STEP_MS;
  return STEP_GRID_ORIGIN_MS + Math.floor(sinceOrigin / pairMs) * pairMs;
}

interface MountedLoop {
  element: HTMLElement;
  run(): void;
  pause(): void;
  /** Pauses where it still looks like it runs. */
  standStill(): void;
  /** Stands still at the place it has at a time of the document timeline. */
  showAt(timelineMs: number): void;
  /** Runs on by itself from where it would be had it never stood still. */
  resume(): void;
}

const LOOK_INTERVAL_MS = 3_000;
const mountedLoops = new Set<MountedLoop>();
let resting = false;
let lookTimer: ReturnType<typeof setTimeout> | null = null;
let looker: IntersectionObserver | null = null;

/**
 * The box an animated element moves in: the first ancestor that stands still, because an element can
 * leave its box and come back. One with `display: contents` has no box, and would never count as
 * being on screen.
 */
function findStillBox(element: HTMLElement): Element {
  let box = element.parentElement;
  while (box && (box.getAnimations().length > 0 || getComputedStyle(box).display === "contents")) {
    box = box.parentElement;
  }
  return box ?? document.documentElement;
}

/**
 * Pauses every loop while none of them is on screen: scrolled away, or in something that is not
 * displayed. Chromium keeps ticking such a loop 60 times a second, at most of the cost of one that
 * shows. One more loop beside a running one costs nothing, so they all run as soon as one shows.
 *
 * An observer may only stay while the loops are paused. While a `transform` loop runs, any
 * IntersectionObserver in the document, and `content-visibility: auto`, makes Chromium run the main
 * thread's whole frame for every step of it. So a look takes one answer and disconnects.
 */
function look(): void {
  lookTimer = null;
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      runLoops();
    } else if (!resting) {
      resting = true;
      for (const loop of mountedLoops) loop.pause();
    }
  });
  looker = observer;
  for (const loop of mountedLoops) observer.observe(findStillBox(loop.element));
}

function stopLooking(): void {
  looker?.disconnect();
  looker = null;
  if (lookTimer !== null) clearTimeout(lookTimer);
  lookTimer = null;
}

/** Runs the loops that rest, and looks again later. */
function runLoops(): void {
  stopLooking();
  if (resting) {
    resting = false;
    for (const loop of mountedLoops) loop.run();
  }
  if (mountedLoops.size > 0) lookTimer = setTimeout(look, LOOK_INTERVAL_MS);
}

let ledStep: number | null = null;
let stepsWithoutWords = 0;
let leadTimer: ReturnType<typeof setTimeout> | undefined;

function stopLeading(): void {
  clearTimeout(leadTimer);
  ledStep = null;
}

function leadOneStep(): void {
  clearTimeout(leadTimer);
  const now = performance.now() - STEP_GRID_ORIGIN_MS;
  const step = Math.floor(now / INDICATOR_STEP_MS);
  if (step !== ledStep && !resting) {
    ledStep = step;
    // The middle of the step, far from both of its ends and their rounding.
    const timelineMs = STEP_GRID_ORIGIN_MS + (step + 0.5) * INDICATOR_STEP_MS;
    for (const loop of mountedLoops) loop.showAt(timelineMs);
  }
  // Words come right at the start of a step, so past it they are not coming.
  leadTimer = setTimeout(stepWithoutWords, (step + 1.25) * INDICATOR_STEP_MS - now);
}

function stepWithoutWords(): void {
  stepsWithoutWords += 1;
  if (stepsWithoutWords <= STEPS_AFTER_WORDS && document.visibilityState === "visible") {
    leadOneStep();
    return;
  }
  stopLeading();
  if (!resting) for (const loop of mountedLoops) loop.resume();
}

/**
 * Moves every loop to the current step from the script, instead of on the browser's own clock, so
 * that a change of the page made right after it is drawn in the same frame. Call it once for each
 * step in which the page changes anyway; the loops run by themselves again half a second after the
 * last call. A step costs one style change for each loop, in a frame that lays out and paints
 * anyway.
 */
export function leadLoops(): void {
  if (mountedLoops.size === 0 || isAppBehind()) return;
  stepsWithoutWords = 0;
  leadOneStep();
}

/**
 * Behind another Mac app every loop stands still where it is drawn, and none is looked for or led.
 * Back in front they all go on from where they would be had they never stood still.
 */
subscribeToAppBehind(() => {
  if (mountedLoops.size === 0) return;
  if (isAppBehind()) {
    stopLooking();
    stopLeading();
    for (const loop of mountedLoops) loop.standStill();
    return;
  }
  for (const loop of mountedLoops) loop.resume();
  resting = false;
  runLoops();
});

function mountLoop(loop: MountedLoop): () => void {
  mountedLoops.add(loop);
  loop.run();
  if (isAppBehind()) loop.standStill();
  // A look under way did not see this one.
  else if (looker || mountedLoops.size === 1) runLoops();
  return () => {
    mountedLoops.delete(loop);
    if (mountedLoops.size > 0) return;
    stopLooking();
    stopLeading();
    resting = false;
  };
}

/**
 * Repeats `loop` on the element the returned ref is attached to, for as long as `loop` is given.
 *
 * The browser's animation engine runs it. A loop over `transform` or `opacity` is carried by the
 * compositor, so the page does no work per frame: no script, no style, no paint.
 *
 * It is declared through the Web Animations API, not a CSS `@keyframes` rule, on purpose. A CSS
 * animation fires `animationiteration`, React listens for that event at the root, and a document
 * with a listener for it makes Chromium bring the main thread up around the end of every cycle of
 * every CSS animation. A script-declared animation has no such event and never wakes it.
 */
export function useIndicatorLoop(loop: IndicatorLoop | null): RefObject<View | null> {
  const target = useRef<View | null>(null);

  useLayoutEffect(() => {
    const element: unknown = target.current;
    if (!loop || !(element instanceof HTMLElement)) {
      return;
    }
    const animation = element.animate(loop.keyframes, {
      duration: loop.durationMs,
      iterations: Number.POSITIVE_INFINITY,
    });
    let startMs = STEP_GRID_ORIGIN_MS;
    const unmountLoop = mountLoop({
      element,
      run() {
        if (loop.phase === "own") startMs = currentStepStartMs();
        // An explicit start also keeps loops that start in the same commit exactly together.
        animation.startTime = startMs;
      },
      pause: () => animation.pause(),
      standStill() {
        animation.pause();
        if (loop.standsAtMs !== undefined) animation.currentTime = loop.standsAtMs;
      },
      showAt(timelineMs) {
        if (animation.playState !== "paused") animation.pause();
        animation.currentTime = Math.max(0, timelineMs - startMs);
      },
      resume() {
        animation.startTime = startMs;
      },
    });
    return () => {
      unmountLoop();
      animation.cancel();
    };
  }, [loop]);

  return target;
}
