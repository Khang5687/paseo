import {
  array,
  assert as assertProperty,
  asyncProperty,
  constant,
  constantFrom,
  integer,
  nat,
  property,
  record,
} from "fast-check";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { getIndicatorSteps } from "@/components/indicator-motion/steps";
import type { ProjectStatusCounts } from "@/hooks/sidebar-workspaces-view-model";
import { ProjectStatusDots } from "./project-status-dots";
import { BLINK_PERIOD_MS } from "./status-blink/cycle";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, React });

// The shared stand-in draws no picture at all; the ring under test is one.
vi.mock("react-native-svg", async (importActual) => ({
  ...(await importActual<typeof import("react-native-svg")>()),
  default: "svg",
  Circle: "circle",
}));

const container = document.createElement("div");
document.body.append(container);
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function show(projects: readonly ProjectStatusCounts[], direction: "column" | "row" = "row") {
  root ??= createRoot(container);
  const strips = projects.map((counts, index) => (
    <ProjectStatusDots key={`project-${index + 1}`} counts={counts} direction={direction} />
  ));
  act(() => root?.render(strips));
}

function dots(status: string): HTMLElement[] {
  return [
    ...container.querySelectorAll<HTMLElement>(
      `[data-testid="sidebar-project-status-dot-${status}"]`,
    ),
  ];
}

const anyCounts = record({
  needsInput: nat(2),
  command: nat(1),
  failed: nat(1),
  attention: nat(2),
  running: nat(4),
  waiting: nat(4),
});

/** What the eye sees of a mark: it blinks or not, and is a filled dot or a dashed ring. */
function look(mark: HTMLElement) {
  const ring = mark.querySelector("circle");
  return {
    blinks: mark.getAnimations().length > 0,
    ring: ring === null ? null : getComputedStyle(ring).strokeDasharray !== "none",
  };
}

it("rule: a chat that waits is a dashed ring held still, one that works a blinking dot", () => {
  assertProperty(
    property(anyCounts, constantFrom("column", "row"), (counts, direction) => {
      show([counts], direction);
      const waiting = dots("waiting");
      const running = dots("running");
      const urgent = counts.needsInput + counts.command + counts.failed + counts.attention;
      const total = urgent + counts.running + counts.waiting;
      // Four places; past that the last one is a "+", and the least urgent lose theirs first.
      const places = total > 4 ? 3 : total;
      expect(running).toHaveLength(Math.min(counts.running, Math.max(0, places - urgent)));
      expect(waiting).toHaveLength(Math.max(0, places - urgent - counts.running));
      for (const mark of waiting) expect(look(mark)).toEqual({ blinks: false, ring: true });
      for (const mark of running) expect(look(mark)).toEqual({ blinks: true, ring: null });
    }),
  );
});

const none = constant(0);
const atWork = record({
  needsInput: none,
  command: none,
  failed: none,
  attention: none,
  waiting: none,
  running: integer({ min: 1, max: 4 }),
});

it("rule: working dots blink together and never draw more often than the rings beside them", async () => {
  await assertProperty(
    asyncProperty(
      array(atWork, { minLength: 1, maxLength: 4 }),
      nat(BLINK_PERIOD_MS),
      async (projects, start) => {
        show([]);
        // The later ones join while the first are already blinking.
        for (let count = 1; count <= projects.length; count += 1) {
          show(projects.slice(0, count));
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        const marks = dots("running");
        const blinks = marks.flatMap((mark) => mark.getAnimations());
        expect(blinks).toHaveLength(marks.length);
        expect(new Set(blinks.map((blink) => blink.startTime)).size).toBe(1);

        for (const blink of blinks) blink.pause();
        const seen = new Set<string>();
        for (let time = start; time < start + BLINK_PERIOD_MS; time += 5) {
          for (const blink of blinks) blink.currentTime = time;
          const shades = new Set(marks.map((mark) => getComputedStyle(mark).opacity));
          expect(shades.size).toBe(1);
          for (const shade of shades) seen.add(shade);
        }
        expect(seen.size).toBeGreaterThan(10);
        expect(seen.size).toBeLessThanOrEqual(getIndicatorSteps(BLINK_PERIOD_MS));
      },
    ),
    { numRuns: 25 },
  );
});
