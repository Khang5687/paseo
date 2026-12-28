import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { STATUS_RING_PERIOD_MS, STATUS_RING_STEPS } from "./geometry";
import { StatusRing } from "./index.web";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root.render(<StatusRing />));
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

function ringEffect() {
  const [animation] = document.getAnimations();
  return { animation: animation!, effect: animation!.effect as KeyframeEffect };
}

it("shows the quarter of each step, and no other, in its window", () => {
  const { animation, effect } = ringEffect();
  const strip = effect.target as HTMLElement;
  const path = strip.querySelector("path")!;
  const quarterLength = path.getTotalLength() / STATUS_RING_STEPS;
  const window = strip.parentElement!.getBoundingClientRect();
  const pointOf = (step: number, along: number) =>
    path.getPointAtLength((step + along) * quarterLength).matrixTransform(path.getScreenCTM()!);
  const halfStroke = Number(path.getAttribute("stroke-width")) / 2;
  animation.pause();

  for (let step = 0; step < STATUS_RING_STEPS; step += 1) {
    animation.currentTime = ((step + 0.5) / STATUS_RING_STEPS) * STATUS_RING_PERIOD_MS;
    const middle = pointOf(step, 0.5);
    const right = middle.x - (window.left + window.width / 2);
    const up = window.top + window.height / 2 - middle.y;
    const degrees = ((Math.atan2(right, up) * 180) / Math.PI + 360) % 360;
    const turned = Math.abs(degrees - (step * 360) / STATUS_RING_STEPS);
    expect(Math.min(turned, 360 - turned)).toBeLessThan(0.5);

    // The whole stroke of a neighbour stays a pixel away, so its smoothed edge does not show.
    const others = [step - 1, step + 1].filter((other) => other >= 0 && other < STATUS_RING_STEPS);
    for (const other of others) {
      for (const along of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        const { y } = pointOf(other, along);
        const away = other < step ? window.top - y : y - window.bottom;
        expect(away - halfStroke).toBeGreaterThan(1);
      }
    }
  }
});

// Moved by the script, a rotation inside a list makes Chromium work out all layers again.
it("slides and never rotates", () => {
  const transforms = ringEffect()
    .effect.getKeyframes()
    .map((frame) => String(frame.transform));
  expect(transforms.map((transform) => transform.replace(/\(.*/, ""))).toEqual([
    "translateY",
    "translateY",
  ]);
});
