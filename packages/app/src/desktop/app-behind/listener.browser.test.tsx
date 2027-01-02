import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ActivityIndicator } from "react-native";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppBehindListener } from "./listener";
import { isAppBehind } from "./state";

let root: Root;
let host: HTMLDivElement;
let tell: ((inFront: boolean) => void) | null;

function runIn(platform: string, inFront: boolean) {
  window.paseoDesktop = {
    platform,
    invoke: async (command) => (command === "desktop_is_app_in_front" ? inFront : undefined),
    events: {
      on: async (event, handler) => {
        if (event === "app-in-front") tell = handler;
        return () => {
          tell = null;
        };
      },
    },
  };
}

async function mountListener(): Promise<Animation> {
  await act(async () =>
    root.render(
      <>
        <AppBehindListener />
        <ActivityIndicator />
      </>,
    ),
  );
  return host.getAnimations({ subtree: true })[0];
}

beforeEach(() => {
  tell = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete window.paseoDesktop;
});

// The first test: the app remembers that it runs on a Mac.
it("asks nothing on another system", async () => {
  runIn("win32", false);
  await mountListener();
  expect(tell).toBeNull();
  expect(isAppBehind()).toBe(false);
});

it("follows the Mac's app in front, and holds a spinner while it is another", async () => {
  runIn("darwin", true);
  const spinner = await mountListener();
  expect([isAppBehind(), spinner.playState]).toEqual([false, "running"]);

  tell!(false);
  expect([isAppBehind(), spinner.playState]).toEqual([true, "paused"]);
  tell!(true);
  expect([isAppBehind(), spinner.playState]).toEqual([false, "running"]);
});

it("knows it is behind when the page loads there", async () => {
  runIn("darwin", false);
  const spinner = await mountListener();
  expect([isAppBehind(), spinner.playState]).toEqual([true, "paused"]);
});
