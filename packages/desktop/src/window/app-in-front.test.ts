import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  app: null as unknown as EventEmitter & { isActive(): boolean },
  windows: [] as unknown[],
}));
vi.mock("electron", () => ({
  get app() {
    return electron.app;
  },
  BrowserWindow: { getAllWindows: () => electron.windows },
}));

import { isAppInFront, setupAppInFrontEvents } from "./app-in-front.js";

const platform = process.platform;
let sent: unknown[][];

function openWindow(name: string, destroyed = false) {
  electron.windows.push({
    isDestroyed: () => destroyed,
    webContents: {
      isDestroyed: () => destroyed,
      send(...message: unknown[]) {
        if (destroyed) throw new Error("Object has been destroyed");
        sent.push([name, ...message]);
      },
    },
  });
}

beforeEach(() => {
  sent = [];
  electron.windows = [];
  electron.app = Object.assign(new EventEmitter(), { isActive: () => false });
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
});

it("tells every window on a Mac when another app comes in front, and when this one is back", () => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  setupAppInFrontEvents();
  openWindow("first");
  openWindow("closing", true);
  openWindow("second");

  electron.app.emit("did-resign-active");
  electron.app.emit("did-become-active");
  expect(sent).toEqual([
    ["first", "paseo:event:app-in-front", false],
    ["second", "paseo:event:app-in-front", false],
    ["first", "paseo:event:app-in-front", true],
    ["second", "paseo:event:app-in-front", true],
  ]);
  expect(isAppInFront()).toBe(false);
});

it.each(["win32", "linux"])("counts as in front all the time on %s", (other) => {
  Object.defineProperty(process, "platform", { value: other });
  setupAppInFrontEvents();
  openWindow("first");
  electron.app.emit("did-resign-active");
  expect(sent).toEqual([]);
  expect(isAppInFront()).toBe(true);
});
