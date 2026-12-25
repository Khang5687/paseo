import { array, assert as assertProperty, constantFrom, property } from "fast-check";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAndroidBack } from "@/components/picture-stage";
import { BackToBoardPress } from "./back-to-board-button";
import { leaveBoardFor } from "./place-store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { android, navigation } = vi.hoisted(() => ({
  /** Android's own order: the newest listener first, until one takes the press. */
  android: { listeners: [] as (() => boolean)[] },
  navigation: { pushed: [] as string[], screenFocused: true },
}));

vi.mock("@/components/ui/isolated-bottom-sheet-modal/back-press", () => ({
  systemBackPress: {
    subscribe: (listener: () => boolean) => {
      android.listeners.push(listener);
      return () => {
        android.listeners = android.listeners.filter((entry) => entry !== listener);
      };
    },
  },
}));
vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  router: { push: (route: string) => navigation.pushed.push(route) },
}));
vi.mock("expo-router/react-navigation", async (importActual) => ({
  ...(await importActual<typeof import("expo-router/react-navigation")>()),
  useIsFocused: () => navigation.screenFocused,
}));

let root: Root | null = null;
const closedSheets: string[] = [];

function OpenSheet() {
  useAndroidBack(true, () => closedSheets.push("sheet"));
  return null;
}

function show({ isFocused = true, sheet = false } = {}) {
  root ??= createRoot(document.createElement("div"));
  act(() =>
    root?.render(
      <>
        <BackToBoardPress serverId="srv" workspaceId="ws" isFocused={isFocused} />
        {sheet ? <OpenSheet /> : null}
      </>,
    ),
  );
}

/** False when nobody takes the press, which on a phone leaves the app. */
function pressBack(): boolean {
  return android.listeners.toReversed().some((listener) => listener());
}

beforeEach(() => {
  navigation.pushed = [];
  navigation.screenFocused = true;
  closedSheets.length = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  act(() => leaveBoardFor(null));
});

const anyStep = constantFrom(
  "the board opens this chat",
  "the board opens another chat",
  "he opens the board",
  "he looks at another workspace",
  "he comes back to this workspace",
  "he opens the settings",
  "he closes the settings",
  "a sheet opens",
  "Back",
);

it("rule: Back in a chat the board opened goes to the board, after what is open over the chat", () => {
  assertProperty(
    property(array(anyStep, { minLength: 1, maxLength: 12 }), (steps) => {
      const now = { opened: "", isFocused: true, isSettings: false, sheet: false };
      navigation.screenFocused = true;
      act(() => leaveBoardFor(null));
      show();
      for (const step of steps) {
        if (step === "the board opens this chat") {
          Object.assign(now, { opened: "ws", isFocused: true, isSettings: false, sheet: false });
        }
        if (step === "the board opens another chat") {
          Object.assign(now, { opened: "other", isFocused: false, sheet: false });
        }
        if (step === "he opens the board") Object.assign(now, { opened: "", sheet: false });
        if (step === "he looks at another workspace") {
          Object.assign(now, { isFocused: false, sheet: false });
        }
        if (step === "he comes back to this workspace") now.isFocused = true;
        if (step === "he opens the settings") {
          Object.assign(now, { isSettings: true, sheet: false });
        }
        if (step === "he closes the settings") now.isSettings = false;
        const isOnScreen = now.isFocused && !now.isSettings;
        if (step === "a sheet opens") now.sheet = isOnScreen;
        navigation.screenFocused = !now.isSettings;
        act(() => leaveBoardFor(now.opened ? `srv:${now.opened}` : null));
        show({ isFocused: now.isFocused, sheet: now.sheet });
        if (step !== "Back") continue;

        navigation.pushed = [];
        closedSheets.length = 0;
        const goesToBoard = !now.sheet && isOnScreen && now.opened === "ws";
        expect(pressBack()).toBe(now.sheet || goesToBoard);
        expect(closedSheets).toEqual(now.sheet ? ["sheet"] : []);
        expect(navigation.pushed).toEqual(goesToBoard ? ["/board"] : []);
        now.sheet = false;
        show({ isFocused: now.isFocused });
      }
    }),
    { numRuns: 200 },
  );
});

describe("Android's Back in a chat the board opened", () => {
  it("goes back to the board", () => {
    leaveBoardFor("srv:ws");
    show();
    expect(pressBack()).toBe(true);
    expect(navigation.pushed).toEqual(["/board"]);
  });

  it("closes a sheet over the chat first", () => {
    leaveBoardFor("srv:ws");
    show({ sheet: true });
    expect(pressBack()).toBe(true);
    expect(closedSheets).toEqual(["sheet"]);
    expect(navigation.pushed).toEqual([]);
  });

  it("is left alone in a chat the board did not open", () => {
    leaveBoardFor("srv:another");
    show();
    expect(pressBack()).toBe(false);
  });

  it("is left alone behind another workspace or another screen", () => {
    leaveBoardFor("srv:ws");
    show({ isFocused: false });
    expect(pressBack()).toBe(false);
    navigation.screenFocused = false;
    show();
    expect(pressBack()).toBe(false);
  });

  it("is left alone once the board is open again", () => {
    leaveBoardFor("srv:ws");
    show();
    act(() => leaveBoardFor(null));
    expect(pressBack()).toBe(false);
  });
});
