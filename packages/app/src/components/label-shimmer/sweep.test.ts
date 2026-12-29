import { describe, expect, test } from "vitest";
import { getRowPass, getRowSweep, getShimmerCycle, getTextSweep } from "./sweep";

const STEP_MS = 1000 / 15;

/** The band's left edge at each step of a pass, and where it was when it crossed the whole row. */
function getPass(input: { rowWidth: number; textEnd: number }) {
  const cycle = getShimmerCycle("Ran 7 commands", undefined);
  const sweep = getRowSweep(input.rowWidth);
  const { inputRange, outputRange } = getRowPass({ sweep, cycle, textEnd: input.textEnd });
  const at = (ms: number) => {
    const right = Math.max(
      1,
      inputRange.findIndex((knot) => knot >= ms),
    );
    const share = (ms - inputRange[right - 1]) / (inputRange[right] - inputRange[right - 1]);
    return outputRange[right - 1] + share * (outputRange[right] - outputRange[right - 1]);
  };
  return Array.from({ length: cycle.steps }, (_, step) => {
    const stepStart = (step * cycle.durationMs) / cycle.steps;
    return {
      x: at(stepStart),
      // A step's start is worked out in floating point and can fall a hair to either side.
      jitter: Math.abs(at(stepStart + 1e-6) - at(Math.max(0, stepStart - 1e-6))),
      crossing: sweep.fromX + (step * (sweep.toX - sweep.fromX)) / cycle.steps,
    };
  });
}

describe("label shimmer sweep", () => {
  test("takes longer on longer labels, between one and 2.3 seconds", () => {
    expect(getShimmerCycle("Shell", "sleep 600").durationMs).toBeCloseTo(1333.3, 0);
    expect(getShimmerCycle("Read", undefined).durationMs).toBeCloseTo(1000);
    expect(getShimmerCycle("  Edit  ", "  a.ts  ")).toEqual(getShimmerCycle("Edit", "a.ts"));
    expect(getShimmerCycle("", undefined).durationMs).toBeCloseTo(1000);
    expect(getShimmerCycle("x".repeat(400), undefined).durationMs).toBeCloseTo(2333.3, 0);
  });

  test("moves fifteen times a second, so a pass is a whole number of steps", () => {
    for (const label of ["", "Read", "Shell", "x".repeat(40), "x".repeat(400)]) {
      const { durationMs, steps } = getShimmerCycle(label, "sleep 600");
      expect(Number.isInteger(steps)).toBe(true);
      expect(durationMs / steps).toBeCloseTo(STEP_MS, 9);
    }
    // The nearest whole step: within half a step of the smooth pass, so the speed reads the same.
    expect(getShimmerCycle("Shell", "sleep 600").steps).toBe(20);
    expect(getShimmerCycle("Read", undefined).steps).toBe(15);
  });

  test("crosses the text from one band width before the label to the end of the last text", () => {
    const sweep = getTextSweep({
      labelSpan: { x: 20, width: 36 },
      secondarySpan: { x: 64, width: 400 },
    });

    expect(sweep.peakWidth).toBeCloseTo(97.68);
    expect(sweep.fromX).toBeCloseTo(20 - 97.68);
    expect(sweep.toX).toBe(464);
  });

  test("ends at the label when there is no secondary text", () => {
    expect(getTextSweep({ labelSpan: { x: 20, width: 36 }, secondarySpan: null })).toEqual({
      peakWidth: 42,
      fromX: -22,
      toX: 56,
    });
  });

  test("keeps the band between 42 and 120 wide on text", () => {
    const wide = getTextSweep({ labelSpan: { x: 0, width: 2000 }, secondarySpan: null });
    const unmeasured = getTextSweep({ labelSpan: { x: 0, width: 0 }, secondarySpan: null });

    expect(wide.peakWidth).toBe(120);
    expect(unmeasured).toEqual({ peakWidth: 42, fromX: -42, toX: 0 });
  });

  test("crosses the whole row with one band width of run-in and run-out", () => {
    const sweep = getRowSweep(300);
    expect(sweep.peakWidth).toBeCloseTo(84);
    expect(sweep.fromX).toBeCloseTo(-84);
    expect(sweep.toX).toBeCloseTo(384);
    expect(getRowSweep(50)).toEqual({ peakWidth: 32, fromX: -32, toX: 82 });
    expect(getRowSweep(2000)).toEqual({ peakWidth: 120, fromX: -120, toX: 2120 });
  });

  test.each([
    { name: "a short label", rowWidth: 390, textEnd: 118 },
    { name: "a label as wide as the row", rowWidth: 390, textEnd: 390 },
    { name: "a very short row", rowWidth: 50, textEnd: 20 },
  ])("crosses the text of $name as before, then waits out of sight", ({ rowWidth, textEnd }) => {
    const pass = getPass({ rowWidth, textEnd });
    const start = pass[0].x;
    const overText = pass.filter(({ crossing }) => crossing < textEnd);
    const pastText = pass.filter(({ crossing }) => crossing >= textEnd);

    expect(start).toBeCloseTo(-getRowSweep(rowWidth).peakWidth);
    for (const { x, crossing } of overText) expect(x).toBeCloseTo(crossing, 9);
    expect(pastText.length).toBeGreaterThan(0);
    for (const { x } of pastText) expect(x).toBe(start);
    for (const { jitter } of pass) expect(jitter).toBeLessThan(1e-5);
  });

  test("crosses the whole way when the text runs past the band's end", () => {
    const pass = getPass({ rowWidth: 100, textEnd: 500 });
    for (const { x, crossing } of pass) expect(x).toBeCloseTo(crossing, 9);
  });
});
