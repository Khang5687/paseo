import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { View } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { STATUS_RING_PERIOD_MS, STATUS_RING_STEPS } from "@/components/status-ring/geometry";
import { LabelShimmer } from "@/components/label-shimmer/index.web";
import { StatusBlink } from "@/components/sidebar/status-blink/index.web";
import { setAppBehind } from "@/desktop/app-behind/state";
import { type IndicatorLoop, leadLoops, useIndicatorLoop } from "./loop.web";
import { stepTogether } from "./step-together.web";
import { INDICATOR_STEP_MS } from "./steps";

// A ring and a shimmer: two stepped loops of different lengths on the step grid, one counted from
// the timeline's origin and one from the step it started in.
const RING: IndicatorLoop = {
  keyframes: [
    { transform: "translateY(0px)", easing: `steps(${STATUS_RING_STEPS})` },
    { transform: "translateY(-378px)" },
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

// Without a height, a box at the edge of the page is on screen or not by a fraction of a pixel.
const INDICATOR_SIZE = { width: 12, height: 12 };

function Indicators() {
  const ringRef = useIndicatorLoop(RING);
  const shimmerRef = useIndicatorLoop(SHIMMER);
  return (
    <>
      <View ref={ringRef} testID="ring" style={INDICATOR_SIZE} />
      <View ref={shimmerRef} testID="shimmer" style={INDICATOR_SIZE} />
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
  vi.useRealTimers();
  setAppBehind(false);
});

/** Lets the loops look whether one of them is on screen, and waits for the answer. */
async function letLoopsLook(): Promise<void> {
  vi.advanceTimersByTime(3_000);
  for (let frame = 0; frame < 3; frame += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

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
])(
  "holds the loops while they are $way, and shows them in step after it",
  async ({ hide, show }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const scroller = document.createElement("div");
    scroller.style.cssText = "height: 100px; overflow: auto";
    document.body.appendChild(scroller);
    const { ring, shimmer } = mountIndicators(scroller);
    const spacer = document.createElement("div");
    spacer.style.height = "2000px";
    scroller.appendChild(spacer);
    const gridOrigin = Number(ring.startTime);
    const states = () => [ring.playState, shimmer.playState];

    await letLoopsLook();
    await expect.poll(states).toEqual(["running", "running"]);
    hide(scroller);
    await letLoopsLook();
    await expect.poll(states).toEqual(["paused", "paused"]);

    // At once, not at the next look.
    show(scroller);
    await expect.poll(states).toEqual(["running", "running"]);
    expect(ring.startTime).toBe(gridOrigin);
    const stepsSinceOrigin = (Number(shimmer.startTime) - gridOrigin) / INDICATOR_STEP_MS;
    expect(stepsSinceOrigin).toBeCloseTo(Math.round(stepsSinceOrigin), 5);
  },
);

it("keeps a loop running while its element passes outside the box it moves in", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const container = document.createElement("div");
  container.style.cssText = "position: relative; width: 50px; height: 20px; overflow: hidden";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<NestedLoops />));
  const loops = container.getAnimations({ subtree: true });
  expect(loops).toHaveLength(2);

  // The shimmer starts 100 px left of the box, so neither element is in it now.
  await letLoopsLook();
  await expect.poll(() => loops.map((loop) => loop.playState)).toEqual(["running", "running"]);

  container.style.display = "none";
  await letLoopsLook();
  await expect.poll(() => loops.map((loop) => loop.playState)).toEqual(["paused", "paused"]);
});

it("keeps a loop running in a wrapper that has no box of its own", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const wrapper = document.createElement("div");
  wrapper.style.display = "contents";
  document.body.appendChild(wrapper);
  root = createRoot(wrapper);
  act(() => root!.render(<Indicators />));

  await letLoopsLook();
  const loops = wrapper.getAnimations({ subtree: true });
  await expect.poll(() => loops.map((loop) => loop.playState)).toEqual(["running", "running"]);
});

it.each(["block", "none"])("stops looking with its last loop, in display: %s", async (display) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mountIndicators();
  (document.body.firstElementChild as HTMLElement).style.display = display;
  await letLoopsLook();

  act(() => root!.unmount());
  root = null;
  expect(vi.getTimerCount()).toBe(0);
});

it("runs every loop again when one more appears where it shows", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { ring } = mountIndicators();
  document.body.firstElementChild!.setAttribute("style", "display: none");
  await letLoopsLook();
  await expect.poll(() => ring.playState).toBe("paused");

  const container = document.createElement("div");
  document.body.appendChild(container);
  const second = createRoot(container);
  act(() => second.render(<Indicators />));
  await letLoopsLook();
  await expect.poll(() => ring.playState).toBe("running");
  act(() => second.unmount());
  await letLoopsLook();
  await expect.poll(() => ring.playState).toBe("paused");
});

/** The step of the grid a loop shows. */
function shownStep(animation: Animation, startMs: number): number {
  return Math.floor((Number(animation.currentTime) + startMs) / INDICATOR_STEP_MS);
}

it("moves the loops in the same task as the words, and lets go of them in step", async () => {
  const { ring, shimmer } = mountIndicators();
  const starts = [Number(ring.startTime), Number(shimmer.startTime)];
  const steps = () => [shownStep(ring, starts[0]), shownStep(shimmer, starts[1])];

  let atTheWords: number[] = [];
  const before = Math.floor(performance.now() / INDICATOR_STEP_MS);
  stepTogether(() => {
    atTheWords = steps();
  });
  const after = Math.floor(performance.now() / INDICATOR_STEP_MS);
  expect(atTheWords[0]).toBeGreaterThanOrEqual(before);
  expect(atTheWords[0]).toBeLessThanOrEqual(after);
  expect(atTheWords[1]).toBe(atTheWords[0]);
  expect([ring.playState, shimmer.playState]).toEqual(["paused", "paused"]);

  // They go on without words, and run by themselves from the place they would have had.
  await expect.poll(() => steps()[0]).toBeGreaterThan(after + 2);
  expect(steps()[1]).toBe(steps()[0]);
  await expect.poll(() => [ring.playState, shimmer.playState]).toEqual(["running", "running"]);
  expect([Number(ring.startTime), Number(shimmer.startTime)]).toEqual(starts);
});

it("leaves loops that nobody sees at rest when words come", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { ring } = mountIndicators();
  document.body.firstElementChild!.setAttribute("style", "display: none");
  await letLoopsLook();
  const restsAt = ring.currentTime;

  leadLoops();
  vi.advanceTimersByTime(1_000);
  expect(ring.playState).toBe("paused");
  expect(ring.currentTime).toBe(restsAt);

  act(() => root!.unmount());
  root = null;
  expect(vi.getTimerCount()).toBe(0);
});

it("stands still behind another app, words or not, and goes on in step in front", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { ring, shimmer } = mountIndicators();
  const starts = [ring.startTime, shimmer.startTime];
  const states = () => [ring.playState, shimmer.playState];
  leadLoops();

  setAppBehind(true);
  await Promise.all([ring.ready, shimmer.ready]);
  const places = [ring.currentTime, shimmer.currentTime];
  // Nothing is left to wake the page: no look, no step.
  expect(vi.getTimerCount()).toBe(0);
  leadLoops();
  await letLoopsLook();
  expect(states()).toEqual(["paused", "paused"]);
  expect([ring.currentTime, shimmer.currentTime]).toEqual(places);

  setAppBehind(false);
  expect([ring.startTime, shimmer.startTime]).toEqual(starts);
  expect(states()).toEqual(["running", "running"]);
  // It looks again whether they are on screen.
  document.body.firstElementChild!.setAttribute("style", "display: none");
  await letLoopsLook();
  expect(states()).toEqual(["paused", "paused"]);
});

it("draws a mark that appears behind another app, and a fading one at its full strength", async () => {
  setAppBehind(true);
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <>
        <Indicators />
        <StatusBlink testID="blink">{null}</StatusBlink>
      </>,
    ),
  );
  const loops = container.getAnimations({ subtree: true });
  expect(loops.map((loop) => loop.playState)).toEqual(["paused", "paused", "paused"]);
  const blink = container.querySelector('[data-testid="blink"]')!;
  expect(getComputedStyle(blink).opacity).toBe("1");

  setAppBehind(false);
  expect(loops.map((loop) => loop.playState)).toEqual(["running", "running", "running"]);
});

const LABEL_AT_30 = {
  rowSize: { width: 300, height: 20 },
  labelSpan: { x: 30, width: 60 },
  secondarySpan: { x: 0, width: 0 },
};

it("leaves the whole label readable while its shimmer stands still", async () => {
  const container = document.createElement("div");
  container.style.cssText = "position: relative; width: 300px; height: 20px";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <LabelShimmer
        label="Thinking"
        labelStyle={null}
        secondaryLabelStyle={null}
        qualifierStyle={null}
        qualifierTextStyle={null}
        measurements={LABEL_AT_30}
      />,
    ),
  );
  const [band, text] = container.getAnimations({ subtree: true });
  // Half way, over the label.
  for (const loop of [band, text]) loop.currentTime = 600;

  setAppBehind(true);
  const highlight = (band.effect as KeyframeEffect).target as HTMLElement;
  const x = new DOMMatrix(getComputedStyle(highlight).transform).m41;
  expect(x + parseFloat(getComputedStyle(highlight).maskSize)).toBeCloseTo(30, 1);
});
