/**
 * @vitest-environment jsdom
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/constants/platform", () => ({ isWeb: false, isNative: true }));
// The launch asks it nothing, and loading it takes longer than the tests.
vi.mock("react-native", () => ({ AppRegistry: {}, AppState: {} }));

beforeEach(() => {
  // One launch per module: each test gets its own.
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The app starts and a host asks how long its data must wait. */
async function launch() {
  const splash = await import(".");
  splash.keepNativeSplash();
  const letIn = vi.fn();
  void splash.untilSavedScreenShown()?.then(letIn);
  const buildSidebar = vi.fn();
  splash.onHiddenScreensDue(buildSidebar);
  await vi.advanceTimersByTimeAsync(0);
  expect(letIn).not.toHaveBeenCalled();
  return {
    splash,
    letIn,
    buildSidebar,
    drawFirstScreen: () => renderHook(() => splash.useNativeSplashLaunchCommit()),
  };
}

it("lets the hosts in and builds the closed sidebar once the first screen is there", async () => {
  const { splash, letIn, buildSidebar, drawFirstScreen } = await launch();
  drawFirstScreen();
  // Two pictures: the one the screen is drawn in, and the one the launch surface leaves in.
  await vi.advanceTimersByTimeAsync(40);
  expect(letIn).toHaveBeenCalledOnce();
  expect(splash.untilSavedScreenShown()).toBeNull();
  expect(buildSidebar).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(300);
  expect(buildSidebar).toHaveBeenCalledOnce();
});

it("lets the hosts in after two seconds when no screen comes", async () => {
  const { splash, letIn, buildSidebar } = await launch();
  await vi.advanceTimersByTimeAsync(1_999);
  expect(letIn).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(letIn).toHaveBeenCalledOnce();
  expect(splash.untilSavedScreenShown()).toBeNull();
  // The launch surface still covers the app.
  expect(buildSidebar).not.toHaveBeenCalled();
});

it("lets the hosts in at once when the first screen needs one", async () => {
  const { splash, letIn } = await launch();
  splash.letHostsIn();
  await vi.advanceTimersByTimeAsync(0);
  expect(letIn).toHaveBeenCalledOnce();
  expect(splash.untilSavedScreenShown()).toBeNull();
});
