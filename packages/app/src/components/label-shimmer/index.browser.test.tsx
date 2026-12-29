import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { INDICATOR_STEP_MS, SLOW_INDICATOR_STEP_MS } from "@/components/indicator-motion/steps";
import { LabelShimmer } from "./index";
import type { LabelMeasurements } from "./sweep";

const MEASUREMENTS: LabelMeasurements = {
  rowSize: { width: 300, height: 20 },
  labelSpan: { x: 0, width: 100 },
  secondarySpan: { x: 0, width: 0 },
};

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
});

function mountShimmer(label: string): Animation[] {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() =>
    root.render(
      <LabelShimmer
        label={label}
        labelStyle={null}
        secondaryLabelStyle={null}
        qualifierStyle={null}
        qualifierTextStyle={null}
        measurements={MEASUREMENTS}
      />,
    ),
  );
  return container.getAnimations({ subtree: true });
}

/** Waits for a frame in a step of the whole grid that is odd or even, as asked. */
async function waitForStep(parity: 0 | 1): Promise<void> {
  const step = () => Math.floor(Number(document.timeline.currentTime) / INDICATOR_STEP_MS);
  do {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  } while (step() % 2 !== parity);
}

it("turns the highlights of two labels over on the same frames, whenever each appeared", async () => {
  await waitForStep(0);
  const first = mountShimmer("Shell");
  await waitForStep(1);
  const second = mountShimmer("Ran 7 commands");

  // The band and the text seen through it, for each label.
  const animations = [...first, ...second];
  expect(animations).toHaveLength(4);
  for (const animation of animations) {
    const effect = animation.effect as KeyframeEffect;
    const steps = Number(effect.getTiming().duration) / SLOW_INDICATOR_STEP_MS;
    expect(effect.getKeyframes()[0].easing).toBe(`steps(${Math.round(steps)})`);
    const apart =
      (Number(animation.startTime) - Number(first[0].startTime)) / SLOW_INDICATOR_STEP_MS;
    expect(apart).toBeCloseTo(Math.round(apart), 3);
  }
});
