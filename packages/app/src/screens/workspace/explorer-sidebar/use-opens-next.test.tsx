/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import { OPENS_NEXT_DELAY_MS, useOpensNext } from "./use-opens-next";

describe("useOpensNext", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    usePanelStore.getState().showMobileAgent();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("follows the workspace a moment later, and not at all when he is back before that", () => {
    const hook = renderHook((canOpen: boolean) => useOpensNext(canOpen), { initialProps: true });
    const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    expect(hook.result.current).toBe(false);
    wait(OPENS_NEXT_DELAY_MS);
    expect(hook.result.current).toBe(true);

    hook.rerender(false);
    wait(OPENS_NEXT_DELAY_MS - 1);
    expect(hook.result.current).toBe(true);
    hook.rerender(true);
    wait(OPENS_NEXT_DELAY_MS);
    expect(hook.result.current).toBe(true);

    hook.rerender(false);
    wait(OPENS_NEXT_DELAY_MS);
    expect(hook.result.current).toBe(false);
  });

  it("does not render in the tap that opens or closes the chat list", () => {
    const render = vi.fn(() => useOpensNext(true));
    renderHook(render);
    act(() => vi.advanceTimersByTime(OPENS_NEXT_DELAY_MS));
    const before = render.mock.calls.length;
    act(() => {
      usePanelStore.getState().showMobileAgentList();
    });
    act(() => {
      usePanelStore.getState().showMobileAgent();
    });
    expect(render).toHaveBeenCalledTimes(before);
  });

  it("changes nothing while the chat list is open", () => {
    const hook = renderHook((canOpen: boolean) => useOpensNext(canOpen), { initialProps: true });
    const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    act(() => {
      usePanelStore.getState().showMobileAgentList();
    });
    wait(OPENS_NEXT_DELAY_MS * 5);
    expect(hook.result.current).toBe(false);
    act(() => {
      usePanelStore.getState().showMobileAgent();
    });
    wait(OPENS_NEXT_DELAY_MS);
    expect(hook.result.current).toBe(true);
    act(() => {
      usePanelStore.getState().showMobileAgentList();
    });
    expect(hook.result.current).toBe(true);
  });
});
