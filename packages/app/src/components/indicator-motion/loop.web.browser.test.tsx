import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { View } from "react-native";
import { afterEach, expect, it } from "vitest";
import { STATUS_RING_PERIOD_MS, STATUS_RING_STEPS } from "@/components/status-ring/geometry";
import { type IndicatorLoop, useIndicatorLoop } from "./loop.web";
import { INDICATOR_STEP_MS } from "./steps";

// A ring and a shimmer: two stepped loops of different lengths on the step grid, one counted from
// the timeline's origin and one from the step it started in.
const RING: IndicatorLoop = {
  keyframes: [
    { transform: "rotate(0deg)", easing: `steps(${STATUS_RING_STEPS})` },
    { transform: "rotate(360deg)" },
  ],
  durationMs: STATUS_RING_PERIOD_MS,
  phase: "shared",
};
const SHIMMER_STEPS = 42;
const SHIMMER: IndicatorLoop = {
  keyframes: [
    { transform: "translateX(-100px)", easing: `steps(${SHIMMER_STEPS})` },
    { transform: "translateX(300px)" },
  ],
  durationMs: SHIMMER_STEPS * INDICATOR_STEP_MS,
  phase: "own",
};

function Indicators() {
  const ringRef = useIndicatorLoop(RING);
  const shimmerRef = useIndicatorLoop(SHIMMER);
  return (
    <>
      <View ref={ringRef} testID="ring" />
      <View ref={shimmerRef} testID="shimmer" />
    </>
  );
}

// A shimmer's band and the text inside it, which moves the other way.
function NestedLoops() {
  const bandRef = useIndicatorLoop(SHIMMER);
  const textRef = useIndicatorLoop(SHIMMER);
  return (
    <View ref={bandRef} style={NESTED_SIZE}>
      <View ref={textRef} style={NESTED_SIZE} />
    </View>
  );
}
const NESTED_SIZE = { width: 20, height: 20 };

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mountIndicators(host: HTMLElement = document.body): {
  ring: Animation;
  shimmer: Animation;
} {
  const container = document.createElement("div");
  host.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Indicators />));
  const animationOf = (testId: string) => {
    const element = container.querySelector(`[data-testid="${testId}"]`);
    const animation = element?.getAnimations()[0];
    if (!animation) throw new Error(`${testId} is not animating`);
    return animation;
  };
  return { ring: animationOf("ring"), shimmer: animationOf("shimmer") };
}

/**
 * Steps through every timeline time, on the microsecond marks a browser stamps frames at, around
 * each of the grid's next `boundaries` step boundaries. Reports how often each loop turned over and
 * the times at which one of the two turned over and the other did not.
 */
function sweepBoundaries(
  loops: { ring: Animation; shimmer: Animation },
  boundaries: number,
): { ringTurnovers: number; shimmerTurnovers: number; turningOneLoop: number[] } {
  const elements = {
    ring: loops.ring.effect as KeyframeEffect,
    shimmer: loops.shimmer.effect as KeyframeEffect,
  };
  const startTimes = {
    ring: Number(loops.ring.startTime),
    shimmer: Number(loops.shimmer.startTime),
  };
  loops.ring.pause();
  loops.shimmer.pause();
  const showAt = (timelineMs: number) => {
    loops.ring.currentTime = timelineMs - startTimes.ring;
    loops.shimmer.currentTime = timelineMs - startTimes.shimmer;
    return {
      ring: getComputedStyle(elements.ring.target!).transform,
      shimmer: getComputedStyle(elements.shimmer.target!).transform,
    };
  };

  const firstStep = Math.ceil(startTimes.shimmer / INDICATOR_STEP_MS) + 1;
  const turnovers = { ringTurnovers: 0, shimmerTurnovers: 0, turningOneLoop: [] as number[] };
  for (let step = firstStep; step < firstStep + boundaries; step += 1) {
    const boundaryUs = Math.round(step * INDICATOR_STEP_MS * 1000);
    let previous = showAt((boundaryUs - 20) / 1000);
    for (let frameUs = boundaryUs - 19; frameUs <= boundaryUs + 20; frameUs += 1) {
      const current = showAt(frameUs / 1000);
      const ringTurned = current.ring !== previous.ring;
      const shimmerTurned = current.shimmer !== previous.shimmer;
      if (ringTurned) turnovers.ringTurnovers += 1;
      if (shimmerTurned) turnovers.shimmerTurnovers += 1;
      if (ringTurned !== shimmerTurned) {
        turnovers.turningOneLoop.push(frameUs / 1000);
      }
      previous = current;
    }
  }
  return turnovers;
}

it("turns loops of different lengths over on the same frame, whenever the frame is stamped", () => {
  const loops = mountIndicators();

  // Each loop turns over once at every boundary, and never on a frame without the other.
  expect(sweepBoundaries(loops, 300)).toEqual({
    ringTurnovers: 300,
    shimmerTurnovers: 300,
    turningOneLoop: [],
  });
});

it.each([
  {
    way: "scrolled away",
    hide: (scroller: HTMLElement) => {
      scroller.scrollTop = 1_000;
    },
    show: (scroller: HTMLElement) => {
      scroller.scrollTop = 0;
    },
  },
  {
    way: "in something not displayed",
    hide: (scroller: HTMLElement) => {
      scroller.style.display = "none";
    },
    show: (scroller: HTMLElement) => {
      scroller.style.display = "block";
    },
  },
])("holds a loop that is $way, and shows it in step when it is back", async ({ hide, show }) => {
  const scroller = document.createElement("div");
  scroller.style.cssText = "height: 100px; overflow: auto";
  document.body.appendChild(scroller);
  const { ring, shimmer } = mountIndicators(scroller);
  const spacer = document.createElement("div");
  spacer.style.height = "2000px";
  scroller.appendChild(spacer);
  const gridOrigin = Number(ring.startTime);
  const states = () => [ring.playState, shimmer.playState];

  hide(scroller);
  await expect.poll(states).toEqual(["paused", "paused"]);

  show(scroller);
  await expect.poll(states).toEqual(["running", "running"]);
  expect(ring.startTime).toBe(gridOrigin);
  const stepsSinceOrigin = (Number(shimmer.startTime) - gridOrigin) / INDICATOR_STEP_MS;
  expect(stepsSinceOrigin).toBeCloseTo(Math.round(stepsSinceOrigin), 5);
});

it("keeps a loop running while its element passes outside the box it moves in", async () => {
  const container = document.createElement("div");
  container.style.cssText = "position: relative; width: 50px; height: 20px; overflow: hidden";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<NestedLoops />));
  const loops = container.getAnimations({ subtree: true });
  expect(loops).toHaveLength(2);

  // The shimmer starts 100 px left of the box, so neither element is in it now.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(loops.map((loop) => loop.playState)).toEqual(["running", "running"]);

  container.style.display = "none";
  await expect.poll(() => loops.map((loop) => loop.playState)).toEqual(["paused", "paused"]);
});
