import { describe, expect, it } from "vitest";
import {
  median,
  percentile,
  refreshRateHz,
  summarizeEntries,
  summarizeFrames,
  summarizeTouch,
} from "./stats";

describe("summarizeFrames", () => {
  it("reads a steady 60 fps run with one hitch", () => {
    const dts = [...Array.from({ length: 199 }, () => 1000 / 60), 50];
    const summary = summarizeFrames(dts);
    expect(summary).not.toBeNull();
    expect(summary?.frames).toBe(200);
    // 200 frames over 3366.7 ms.
    expect(summary?.avgFps).toBe(59.4);
    // 1 % of 200 frames is the 2 slowest: the 50 ms hitch and one 16.7 ms frame, 33.3 ms on average.
    expect(summary?.low1Fps).toBe(30);
    expect(summary?.worstMs).toBe(50);
  });

  it("drops gaps that are not frames", () => {
    expect(summarizeFrames([16.7, Number.NaN, 0, -3, 16.7])?.frames).toBe(2);
    expect(summarizeFrames([16.7])).toBeNull();
  });
});

describe("refreshRateHz", () => {
  it("reads the screen, not the capped frame rate", () => {
    // A 60 fps cap on a 120 Hz screen: every callback still comes 8.3 ms apart.
    const gaps = Array.from({ length: 120 }, () => 1000 / 120);
    expect(refreshRateHz(gaps)).toBe(120);
  });

  it("ignores the odd long gap and needs enough gaps", () => {
    const gaps = [...Array.from({ length: 58 }, () => 1000 / 60), 120, 400];
    expect(refreshRateHz(gaps)).toBe(60);
    expect(refreshRateHz(gaps.slice(0, 9))).toBeNull();
  });

  it("says nothing when the page draws too slowly to see the screen", () => {
    // Software WebGL at 15 fps: every callback waits on the last frame.
    expect(refreshRateHz(Array.from({ length: 15 }, () => 66.7))).toBeNull();
  });
});

describe("summarizeTouch", () => {
  it("takes the 95th percentile over a pan", () => {
    const delays = Array.from({ length: 20 }, (_, index) => index + 1);
    expect(summarizeTouch(delays)).toEqual({ p95Ms: 19, samples: 20 });
  });

  it("treats a few moves as a tap", () => {
    expect(summarizeTouch([3, 4, 5, 6])).toBeNull();
  });
});

describe("summarizeEntries", () => {
  it("gives the median, the last one and the count", () => {
    expect(summarizeEntries([90, 40, 60, 210])).toEqual({ medianMs: 75, lastMs: 210, count: 4 });
    expect(summarizeEntries([])).toBeNull();
  });
});

describe("median and percentile", () => {
  it("do not reorder the caller's values", () => {
    const values = [5, 1, 3];
    expect(median(values)).toBe(3);
    expect(percentile(values, 1)).toBe(5);
    expect(values).toEqual([5, 1, 3]);
  });
});
