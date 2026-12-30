/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportNativeUserActivity } from "@/hooks/native-user-activity";
import { usePanelStore } from "@/stores/panel-store";
import { useIsFirstScreenDone } from "./first-screen-done";

vi.mock("@/constants/platform", async (original) => ({
  ...(await original<typeof import("@/constants/platform")>()),
  isWeb: false,
  isNative: true,
}));

beforeEach(() => {
  vi.useFakeTimers();
  usePanelStore.getState().showMobileAgent();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The first screen is there. Whether the closed chat list may be built is `result.current`. */
function firstScreen() {
  const { result } = renderHook(() => useIsFirstScreenDone());
  return result;
}

it("builds the chat list a moment after the first screen", async () => {
  const isListBuilt = firstScreen();
  expect(isListBuilt.current).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(isListBuilt.current).toBe(true);
});

it("builds the chat list at once at a touch", () => {
  const isListBuilt = firstScreen();
  act(() => reportNativeUserActivity());
  expect(isListBuilt.current).toBe(true);
});

it("builds the chat list at once when a screen reader taps the menu button, which is no touch", () => {
  const isListBuilt = firstScreen();
  act(() => {
    usePanelStore.getState().toggleMobileAgentList();
  });
  expect(isListBuilt.current).toBe(true);
});

it("builds the chat list at once when Back in Settings opens it", () => {
  const isListBuilt = firstScreen();
  act(() => {
    usePanelStore.getState().showMobileAgentList();
  });
  expect(isListBuilt.current).toBe(true);
});

it("builds the chat list at once when the app starts with it open", () => {
  usePanelStore.getState().showMobileAgentList();
  expect(firstScreen().current).toBe(true);
});
