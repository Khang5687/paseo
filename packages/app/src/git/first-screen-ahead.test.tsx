/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import { FIRST_SCREEN_DELAY_MS, useFirstScreenAhead } from "./first-screen-ahead";

describe("useFirstScreenAhead", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    usePanelStore.getState().showMobileAgent();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits a moment each time the panel becomes the one that opens next", () => {
    const hook = renderHook((opensNext: boolean) => useFirstScreenAhead(opensNext), {
      initialProps: true,
    });
    const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    wait(FIRST_SCREEN_DELAY_MS - 1);
    expect(hook.result.current).toBe(false);
    wait(1);
    expect(hook.result.current).toBe(true);

    hook.rerender(false);
    expect(hook.result.current).toBe(false);
    hook.rerender(true);
    expect(hook.result.current).toBe(false);
    wait(FIRST_SCREEN_DELAY_MS);
    expect(hook.result.current).toBe(true);
  });

  it("does not render in the tap that opens or closes the chat list", () => {
    const render = vi.fn(() => useFirstScreenAhead(true));
    renderHook(render);
    act(() => vi.advanceTimersByTime(FIRST_SCREEN_DELAY_MS));
    const before = render.mock.calls.length;
    act(() => {
      usePanelStore.getState().showMobileAgentList();
    });
    act(() => {
      usePanelStore.getState().showMobileAgent();
    });
    expect(render).toHaveBeenCalledTimes(before);
  });

  it("does not start while the chat list is open, and keeps what it started", () => {
    act(() => {
      usePanelStore.getState().showMobileAgentList();
    });
    const hook = renderHook(() => useFirstScreenAhead(true));
    const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    wait(FIRST_SCREEN_DELAY_MS * 5);
    expect(hook.result.current).toBe(false);
    act(() => {
      usePanelStore.getState().showMobileAgent();
    });
    wait(FIRST_SCREEN_DELAY_MS);
    expect(hook.result.current).toBe(true);
    act(() => {
      usePanelStore.getState().showMobileAgentList();
    });
    expect(hook.result.current).toBe(true);
  });
});
