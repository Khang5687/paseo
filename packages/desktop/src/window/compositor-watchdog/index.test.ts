import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const silent = () => {};

const electron = vi.hoisted(() => ({
  app: { getAppMetrics: () => [{ type: "GPU", pid: 4242 }] },
  powerMonitor: null as unknown as EventEmitter & { getSystemIdleTime(): number },
  screen: null as unknown as EventEmitter,
}));
vi.mock("electron", () => ({
  app: electron.app,
  get powerMonitor() {
    return electron.powerMonitor;
  },
  get screen() {
    return electron.screen;
  },
}));

import { setupDarwinCompositorWatchdog, shouldRecoverFromFrameStall } from ".";

describe("compositor-watchdog", () => {
  describe("shouldRecoverFromFrameStall", () => {
    const recoverable = {
      stalledChecks: 3,
      recovering: false,
      msSinceLastRecovery: 120_000,
      consecutiveRecoveries: 0,
    };

    it("recovers once the stall threshold is reached", () => {
      expect(shouldRecoverFromFrameStall(recoverable)).toBe(true);
    });

    it("waits until the stall threshold is reached", () => {
      expect(shouldRecoverFromFrameStall({ ...recoverable, stalledChecks: 2 })).toBe(false);
    });

    it("does not recover while a recovery is already in progress", () => {
      expect(shouldRecoverFromFrameStall({ ...recoverable, recovering: true })).toBe(false);
    });

    it("respects the cooldown between recoveries", () => {
      expect(shouldRecoverFromFrameStall({ ...recoverable, msSinceLastRecovery: 30_000 })).toBe(
        false,
      );
    });

    it("stops recovering after the consecutive-recovery cap", () => {
      expect(shouldRecoverFromFrameStall({ ...recoverable, consecutiveRecoveries: 3 })).toBe(false);
    });
  });

  describe("the watch on a window", () => {
    const platform = process.platform;
    let idleSeconds: number;
    let isVisible: boolean;
    let drawsFrames: boolean;
    let visibilityState: string;
    let probes: number;
    let win: EventEmitter;
    let contents: EventEmitter;
    let restartGpu: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.useFakeTimers();
      Object.defineProperty(process, "platform", { value: "darwin" });
      vi.spyOn(console, "warn").mockImplementation(silent);
      restartGpu = vi.spyOn(process, "kill").mockReturnValue(true);
      idleSeconds = 0;
      isVisible = true;
      drawsFrames = true;
      visibilityState = "visible";
      probes = 0;
      electron.powerMonitor = Object.assign(new EventEmitter(), {
        getSystemIdleTime: () => idleSeconds,
      });
      electron.screen = new EventEmitter();
      contents = Object.assign(new EventEmitter(), {
        executeJavaScript: async () => {
          probes += 1;
          return { producedFrame: drawsFrames, visibilityState };
        },
      });
      win = Object.assign(new EventEmitter(), {
        webContents: contents,
        isDestroyed: () => false,
        isVisible: () => isVisible,
        isMinimized: () => false,
      });
      setupDarwinCompositorWatchdog(win as unknown as BrowserWindow);
    });

    afterEach(() => {
      win.emit("closed");
      Object.defineProperty(process, "platform", { value: platform });
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    async function settle() {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      probes = 0;
    }

    it("draws two frames a minute in an idle window", async () => {
      await settle();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(probes).toBe(20);
      expect(restartGpu).not.toHaveBeenCalled();
    });

    it("leaves a hidden window alone until it shows again", async () => {
      await settle();
      isVisible = false;
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(probes).toBe(0);

      isVisible = true;
      win.emit("show");
      await vi.advanceTimersByTimeAsync(0);
      expect(probes).toBe(1);
    });

    it("repairs a freeze within 6 seconds of an unlock", async () => {
      await settle();
      electron.powerMonitor.emit("lock-screen");
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(probes).toBe(0);

      drawsFrames = false;
      electron.powerMonitor.emit("unlock-screen");
      await vi.advanceTimersByTimeAsync(6_000);
      expect(restartGpu).toHaveBeenCalledExactlyOnceWith(4242, "SIGKILL");
    });

    it("repairs a freeze within 6 seconds of the first input after a display sleep", async () => {
      await settle();
      idleSeconds = 60;
      await vi.advanceTimersByTimeAsync(40_000);

      drawsFrames = false;
      idleSeconds = 0;
      contents.emit("input-event");
      await vi.advanceTimersByTimeAsync(6_000);
      expect(restartGpu).toHaveBeenCalledTimes(1);
    });

    it("repairs a freeze when the page still counts as hidden as the window comes back", async () => {
      await settle();
      drawsFrames = false;
      visibilityState = "hidden";
      win.emit("show");
      await vi.advanceTimersByTimeAsync(500);
      visibilityState = "visible";
      await vi.advanceTimersByTimeAsync(7_500);
      expect(restartGpu).toHaveBeenCalledTimes(1);
    });

    it("watches closely after a return whose input went elsewhere", async () => {
      await settle();
      idleSeconds = 60;
      await vi.advanceTimersByTimeAsync(30_000);
      idleSeconds = 0;
      await vi.advanceTimersByTimeAsync(30_000);
      probes = 0;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(probes).toBe(5);
      expect(contents.listenerCount("input-event")).toBe(0);
    });

    it("goes on after the clock is set back", async () => {
      await settle();
      vi.setSystemTime(Date.now() - 60 * 60_000);
      win.emit("focus");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(probes).toBe(1);
    });

    it("repairs a freeze that nothing announced", async () => {
      await settle();
      drawsFrames = false;
      await vi.advanceTimersByTimeAsync(36_000);
      expect(restartGpu).toHaveBeenCalledTimes(1);
    });

    it("counts a burst of events as one missing frame", async () => {
      await settle();
      drawsFrames = false;
      for (let event = 0; event < 5; event += 1) {
        win.emit("focus");
        await vi.advanceTimersByTimeAsync(300);
      }
      drawsFrames = true;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restartGpu).not.toHaveBeenCalled();
    });

    it("keeps watching a window whose page never answers", async () => {
      await settle();
      let asked = 0;
      Object.assign(contents, {
        executeJavaScript: () => {
          asked += 1;
          return new Promise(() => {});
        },
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(asked).toBe(2);
    });
  });
});
