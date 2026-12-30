import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { configureIdleFrames } = require("./with-android-idle-frames");
const reactNative = path.dirname(
  createRequire(import.meta.url).resolve("react-native/package.json"),
);

describe("Android idle frames", () => {
  it("has classes compiled from the installed, patched React Native", () => {
    const folder = path.join(__dirname, "../android-idle-frames");
    const compiled = JSON.parse(readFileSync(path.join(folder, "classes.json"), "utf8"));
    const jar = readFileSync(path.join(folder, "classes.jar"));
    expect(createHash("sha256").update(jar).digest("hex")).toBe(compiled.classesSha256);
    const digest = createHash("sha256");
    for (const source of compiled.sources)
      digest.update(readFileSync(path.join(reactNative, source)));
    // Different: the build would stop too. docs/android.md#idle-frames says how to compile them.
    expect(digest.digest("hex")).toBe(compiled.sourcesSha256);
    const { version } = JSON.parse(readFileSync(path.join(reactNative, "package.json"), "utf8"));
    expect(version).toBe(compiled.reactNative);
  });

  it("is applied once", () => {
    const configured = configureIdleFrames("allprojects {}\n");
    expect(configured).toContain("react-android.gradle");
    expect(configureIdleFrames(configured)).toBe(configured);
  });
});

type FrameCallback = (timestamp: number) => void;
interface UiRuntime {
  __callMicrotasks: () => void;
  queueMicrotask: (callback: () => void) => void;
  requestAnimationFrame: (callback: FrameCallback) => number;
  cancelAnimationFrame: (handle: number) => void;
  requestAnimationFrameFinalizer: (callback: () => void) => void;
  __nativeRequestAnimationFrame: (callback: FrameCallback) => void;
  __flushAnimationFrame: FrameCallback;
  __frameTimestamp: number | undefined;
}

describe("the UI runtime's frames", () => {
  const runtime = globalThis as unknown as UiRuntime;
  const names = [
    "__callMicrotasks",
    "queueMicrotask",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "requestAnimationFrameFinalizer",
    "__nativeRequestAnimationFrame",
    "__flushAnimationFrame",
    "__frameTimestamp",
  ] as const;
  const before = names.map((name) => [name, Reflect.get(globalThis, name)] as const);
  const nativeFrames: FrameCallback[] = [];
  const microtasks: (() => void)[] = [];
  const ran: string[] = [];
  const mark = (name: string) => () => void ran.push(name);
  const boom = () => {
    throw new Error("boom");
  };
  let now = 0;
  const frame = () => {
    now += 16;
    for (const callback of nativeFrames.splice(0)) callback(now);
  };

  beforeEach(async () => {
    const built = await import(
      // @ts-expect-error The built file has no declarations at this path.
      "react-native-worklets/lib/module/runLoop/uiRuntime/requestAnimationFrame.js"
    );
    for (const list of [nativeFrames, microtasks, ran]) list.length = 0;
    runtime.queueMicrotask = (callback) => void microtasks.push(callback);
    runtime.__callMicrotasks = () => {
      while (microtasks.length > 0) microtasks.shift()!();
    };
    runtime.__nativeRequestAnimationFrame = (callback) => void nativeFrames.push(callback);
    built.setupRequestAnimationFrame();
  });
  afterEach(() => {
    for (const [name, value] of before) Reflect.set(globalThis, name, value);
  });

  it("asks for a frame only while something waits for one", () => {
    const idleAtStart = nativeFrames.length;
    let steps = 0;
    const step = () => {
      steps++;
      if (steps < 3) runtime.requestAnimationFrame(step);
    };
    runtime.requestAnimationFrame(step);
    runtime.requestAnimationFrame(mark("other"));
    const requested = nativeFrames.length;
    for (let count = 0; count < 3; count++) frame();
    expect([idleAtStart, requested, nativeFrames.length]).toEqual([0, 1, 0]);
    expect([steps, ran]).toEqual([3, ["other"]]);
  });

  it("runs a finalizer and a microtask that were queued while idle", () => {
    runtime.requestAnimationFrameFinalizer(mark("finalizer"));
    frame();
    runtime.queueMicrotask(mark("microtask"));
    frame();
    expect(ran).toEqual(["finalizer", "microtask"]);
    expect(nativeFrames).toHaveLength(0);
  });

  it("keeps going after a callback or a finalizer throws", () => {
    runtime.requestAnimationFrame(boom);
    runtime.requestAnimationFrameFinalizer(boom);
    runtime.requestAnimationFrameFinalizer(mark("after"));
    expect(frame).toThrow("boom");
    expect(frame).toThrow("boom");
    frame();
    expect(ran).toEqual(["after"]);
    expect(nativeFrames).toHaveLength(0);
  });
});
