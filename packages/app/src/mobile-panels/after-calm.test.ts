/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import { scheduleAfterCalm } from "./after-calm";

const DELAY_MS = 1000;

/** The part of a workspace switch this waits for. */
function createSwitch() {
  const listeners = new Set<() => void>();
  let isActive = false;
  return {
    listeners,
    isSwitchActive: () => isActive,
    subscribeSwitch: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: boolean) {
      isActive = next;
      for (const listener of listeners) listener();
    },
  };
}

describe("scheduleAfterCalm", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    usePanelStore.getState().showMobileAgent();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts from the moment the opened chat is on screen, not from the tap", () => {
    const chatSwitch = createSwitch();
    const work = vi.fn();
    usePanelStore.getState().showMobileAgentList();
    scheduleAfterCalm({ delayMs: DELAY_MS, work, ...chatSwitch });
    vi.advanceTimersByTime(DELAY_MS * 3);

    usePanelStore.getState().showMobileAgent();
    chatSwitch.set(true);
    vi.advanceTimersByTime(DELAY_MS * 3);
    expect(work).not.toHaveBeenCalled();

    chatSwitch.set(false);
    vi.advanceTimersByTime(DELAY_MS - 1);
    expect(work).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(work).toHaveBeenCalledTimes(1);

    expect(chatSwitch.listeners.size).toBe(0);
    usePanelStore.getState().showMobileAgentList();
    usePanelStore.getState().showMobileAgent();
    vi.advanceTimersByTime(DELAY_MS * 3);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("starts again when the chat list opens before the time is up", () => {
    const work = vi.fn();
    scheduleAfterCalm({ delayMs: DELAY_MS, work, ...createSwitch() });
    vi.advanceTimersByTime(DELAY_MS - 1);
    usePanelStore.getState().showMobileAgentList();
    vi.advanceTimersByTime(DELAY_MS * 3);
    expect(work).not.toHaveBeenCalled();
    usePanelStore.getState().showMobileAgent();
    vi.advanceTimersByTime(DELAY_MS);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("drops the work when told to", () => {
    const work = vi.fn();
    const drop = scheduleAfterCalm({ delayMs: DELAY_MS, work, ...createSwitch() });
    drop();
    vi.advanceTimersByTime(DELAY_MS * 3);
    expect(work).not.toHaveBeenCalled();
  });
});
