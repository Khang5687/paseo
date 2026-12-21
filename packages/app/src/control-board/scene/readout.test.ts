import { describe, expect, it } from "vitest";
import { addSceneEntry, EMPTY_SCENE_NUMBERS, sceneCopyLine, type SceneNumbers } from "./readout";

describe("sceneCopyLine", () => {
  it("says what has not been measured yet", () => {
    const line = sceneCopyLine(EMPTY_SCENE_NUMBERS, { device: "iPad, iOS 18.2", layout: null });
    expect(line).toContain("entry warm: none yet");
    expect(line).toContain("20 s run: not run");
    expect(line).toContain("screen: unknown");
    expect(line).toContain("touch to motion: no pan yet");
    expect(line).not.toContain("\n");
  });

  it("puts every number on one line", () => {
    let numbers: SceneNumbers = {
      ...EMPTY_SCENE_NUMBERS,
      gpu: "Apple GPU",
      fpsNow: 59.8,
      hz: 120,
      test: {
        type: "test",
        avgFps: 58.9,
        low1Fps: 41.2,
        worstMs: 31.5,
        frames: 1178,
        quality: "high",
        capMax: false,
      },
      touch: { p95Ms: 14.2, samples: 88 },
      reloads: 1,
    };
    numbers = addSceneEntry(numbers, "warm", 80);
    numbers = addSceneEntry(numbers, "warm", 60);
    numbers = addSceneEntry(numbers, "cold", 640);
    const line = sceneCopyLine(numbers, {
      device: "OnePlus CPH2581, Android 15",
      layout: "phone 412x915",
    });
    expect(line).toContain("device: OnePlus CPH2581, Android 15");
    expect(line).toContain("layout: phone 412x915");
    expect(line).toContain("entry warm: median 70 ms, last 60 ms, 2 entries");
    expect(line).toContain("entry cold: median 640 ms, last 640 ms, 1 entries");
    expect(line).toContain(
      "20 s run (high, capped): avg 58.9 fps, 1% low 41.2 fps, worst 31.5 ms, 1178 frames",
    );
    expect(line).toContain("screen: 120 Hz");
    expect(line).toContain("touch to motion 95%: 14.2 ms over 88 moves");
    expect(line).toContain("page restarts: 1, GPU rebuilds: 0");
  });

  it("keeps the last 50 entries of a kind", () => {
    let numbers = EMPTY_SCENE_NUMBERS;
    for (let index = 0; index < 60; index++) numbers = addSceneEntry(numbers, "cold", index);
    expect(numbers.entries.cold).toHaveLength(50);
    expect(numbers.entries.cold[0]).toBe(10);
    expect(numbers.entries.warm).toEqual([]);
  });
});
