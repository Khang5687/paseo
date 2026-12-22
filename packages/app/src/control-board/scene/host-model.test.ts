import { describe, expect, it } from "vitest";
import {
  diesTooOften,
  INITIAL_SCENE_HOST_STATE,
  isSceneOpaque,
  reduceSceneHost,
  shouldMountScene,
  type SceneHostEvent,
  type SceneHostState,
  type SceneHostStep,
} from "./host-model";

function run(events: SceneHostEvent[], start: SceneHostState = INITIAL_SCENE_HOST_STATE) {
  let state = start;
  const measured: NonNullable<SceneHostStep["measured"]>[] = [];
  for (const event of events) {
    const step = reduceSceneHost(state, event);
    state = step.state;
    if (step.measured) measured.push(step.measured);
  }
  return { state, measured };
}

const sync = (
  mounted: boolean,
  shown: boolean,
  now: number,
  boardPressAt: number | null = null,
): SceneHostEvent => ({ type: "sync", mounted, shown, now, boardPressAt });

describe("shouldMountScene", () => {
  it("keeps a warm page once the app settles, and a cold one only on the board", () => {
    expect(shouldMountScene({ keepWarm: true, settled: false, shown: false })).toBe(false);
    expect(shouldMountScene({ keepWarm: true, settled: true, shown: false })).toBe(true);
    expect(shouldMountScene({ keepWarm: false, settled: true, shown: false })).toBe(false);
    expect(shouldMountScene({ keepWarm: false, settled: false, shown: true })).toBe(true);
  });
});

describe("diesTooOften", () => {
  it("gives up on the third death within two minutes, not on three in a day", () => {
    expect(diesTooOften([0, 30_000], 30_000)).toBe(false);
    expect(diesTooOften([0, 30_000, 90_000], 90_000)).toBe(true);
    expect(diesTooOften([0, 1_000_000, 2_000_000], 2_000_000)).toBe(false);
  });
});

describe("reduceSceneHost", () => {
  it("measures a warm entry from the press on Board to the first live frame", () => {
    const { state, measured } = run([
      sync(true, false, 0),
      { type: "frame", live: false, now: 900 },
      sync(true, true, 5_040, 5_000),
      { type: "frame", live: true, now: 5_072 },
    ]);
    expect(measured).toEqual([{ kind: "warm", ms: 72 }]);
    expect(isSceneOpaque(state)).toBe(true);
  });

  it("calls an entry cold when the page had not drawn before the board showed", () => {
    const { measured } = run([
      sync(false, true, 1_000, 990),
      sync(true, true, 1_001, 990),
      { type: "frame", live: false, now: 1_400 },
      { type: "frame", live: true, now: 1_420 },
    ]);
    expect(measured).toEqual([{ kind: "cold", ms: 430 }]);
  });

  it("starts at the show when the last press is too old", () => {
    const { measured } = run([
      sync(true, false, 0),
      { type: "frame", live: false, now: 100 },
      sync(true, true, 20_000, 1_000),
      { type: "frame", live: true, now: 20_030 },
    ]);
    expect(measured).toEqual([{ kind: "warm", ms: 30 }]);
  });

  it("keeps the still until the page draws, and again after the page dies", () => {
    let { state } = run([sync(true, true, 0)]);
    expect(isSceneOpaque(state)).toBe(false);
    ({ state } = run([{ type: "frame", live: true, now: 10 }], state));
    expect(isSceneOpaque(state)).toBe(true);
    const generation = state.generation;
    ({ state } = run([{ type: "pageGone" }], state));
    expect(isSceneOpaque(state)).toBe(false);
    expect(state.generation).toBe(generation + 1);
  });

  it("turns a waiting warm entry cold when the page dies before its first live frame", () => {
    const { measured } = run([
      sync(true, false, 0),
      { type: "frame", live: false, now: 50 },
      sync(true, true, 1_000, 1_000),
      { type: "pageGone" },
      { type: "frame", live: true, now: 1_600 },
    ]);
    expect(measured).toEqual([{ kind: "cold", ms: 600 }]);
  });

  it("measures nothing for frames while the board is away", () => {
    const { state, measured } = run([
      sync(true, true, 0),
      { type: "frame", live: true, now: 10 },
      sync(true, false, 20),
      { type: "frame", live: true, now: 30 },
    ]);
    expect(measured).toHaveLength(1);
    expect(isSceneOpaque(state)).toBe(false);
  });

  it("gives every new web view a new key and forgets its drawing on unmount", () => {
    const { state } = run([
      sync(true, false, 0),
      { type: "frame", live: false, now: 10 },
      sync(false, false, 20),
      sync(true, false, 30),
    ]);
    expect(state.generation).toBe(2);
    expect(state.drawn).toBe(false);
  });
});
