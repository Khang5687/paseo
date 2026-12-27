import { useLayoutEffect, useRef, type RefObject } from "react";
import type { View } from "react-native";
import { INDICATOR_STEP_MS } from "./steps";

// Where the step grid starts on the document timeline. Browsers stamp a frame at a whole number of
// microseconds, often coarsened to 5 or 100. Each loop works out a step boundary from its own
// duration, so floating-point rounding can put a boundary that falls exactly on a frame's stamp
// before that frame for one loop and after it for another: the two then turn over on consecutive
// frames, and the window draws one more. Every third boundary of a grid from 0 is a whole number of
// milliseconds and so falls on a stamp. Starting the grid 2.5 µs in keeps every boundary at least
// a sixth of a microsecond from any stamp, far beyond the rounding.
const STEP_GRID_ORIGIN_MS = 0.0025;

export interface IndicatorLoop {
  /** One cycle. Keep the array's identity stable: a new array restarts the loop. */
  keyframes: Keyframe[];
  durationMs: number;
  /**
   * `shared` puts every instance at the same point of the cycle, wherever and whenever it mounted:
   * the loop counts from the step grid's origin instead of from its own start. `own` starts
   * the cycle at the step of the indicator step grid the loop starts in, so a stepped loop turns
   * over with every other; see `steps.ts`.
   */
  phase: "shared" | "own";
}

// The start of the step of the indicator step grid the document timeline is in now.
function currentStepStartMs(): number {
  const sinceOrigin = Number(document.timeline.currentTime ?? 0) - STEP_GRID_ORIGIN_MS;
  return STEP_GRID_ORIGIN_MS + Math.floor(sinceOrigin / INDICATOR_STEP_MS) * INDICATOR_STEP_MS;
}

interface MountedLoop {
  element: HTMLElement;
  run(): void;
  pause(): void;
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

function mountLoop(loop: MountedLoop): () => void {
  mountedLoops.add(loop);
  loop.run();
  // A look under way did not see this one.
  if (looker || mountedLoops.size === 1) runLoops();
  return () => {
    mountedLoops.delete(loop);
    if (mountedLoops.size > 0) return;
    stopLooking();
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
    const unmountLoop = mountLoop({
      element,
      run() {
        // An explicit start also keeps loops that start in the same commit exactly together.
        animation.startTime = loop.phase === "shared" ? STEP_GRID_ORIGIN_MS : currentStepStartMs();
      },
      pause: () => animation.pause(),
    });
    return () => {
      unmountLoop();
      animation.cancel();
    };
  }, [loop]);

  return target;
}
