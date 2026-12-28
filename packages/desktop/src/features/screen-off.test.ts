import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: {}, powerMonitor: {} }));

import { watchScreenOff } from "./screen-off";

describe("watchScreenOff", () => {
  let power: EventEmitter & { getSystemIdleTime(): number };
  let touchedAt: number;
  let changes: boolean[];
  let isOff: () => boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    touchedAt = Date.now();
    power = Object.assign(new EventEmitter(), {
      getSystemIdleTime: () => Math.floor((Date.now() - touchedAt) / 1000),
    });
    changes = [];
    isOff = watchScreenOff(power, (off) => changes.push(off));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("follows the lock", () => {
    power.emit("lock-screen");
    expect(isOff()).toBe(true);
    power.emit("unlock-screen");
    expect(isOff()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it("stays off while the computer wakes with its lid closed", () => {
    power.emit("suspend");
    for (let wake = 0; wake < 3; wake += 1) {
      vi.advanceTimersByTime(20 * 60_000);
      power.emit("resume");
      vi.advanceTimersByTime(60_000);
      power.emit("suspend");
    }
    expect(changes).toEqual([true]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stays off after a wake-up when the idle time leaves out the sleep", () => {
    vi.advanceTimersByTime(3_000);
    power.emit("suspend");
    vi.advanceTimersByTime(20 * 60_000);
    touchedAt += 20 * 60_000;
    power.emit("resume");
    vi.advanceTimersByTime(60_000);
    expect(isOff()).toBe(true);
  });

  it("is on again when someone touches a computer without a lock after its sleep", () => {
    power.emit("suspend");
    vi.advanceTimersByTime(60_000);
    power.emit("resume");
    vi.advanceTimersByTime(10_000);
    touchedAt = Date.now();
    vi.advanceTimersByTime(5_000);
    expect(changes).toEqual([true, false]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stays off when it wakes up locked and someone types the wrong password", () => {
    power.emit("lock-screen");
    power.emit("suspend");
    power.emit("resume");
    vi.advanceTimersByTime(10_000);
    touchedAt = Date.now();
    vi.advanceTimersByTime(5_000);
    expect(isOff()).toBe(true);
    power.emit("unlock-screen");
    expect(changes).toEqual([true, false]);
  });
});
