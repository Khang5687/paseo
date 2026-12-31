import { array, assert as assertProperty, constantFrom, property, record } from "fast-check";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ThemedStack } from "./themed-stack";

/** What the app's own stack paints under every screen. */
const painted = vi.hoisted(() => ({ backgrounds: [] as unknown[] }));
vi.mock("expo-router", async (importActual) => {
  const actual = await importActual<typeof import("expo-router")>();
  // The real stack needs the whole router. This one reads its colors where the real one does.
  function Stack() {
    painted.backgrounds.push(actual.useTheme().colors.background);
    return null;
  }
  return { ...actual, Stack };
});

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const screens = array(constantFrom("index", "h/[serverId]", "settings", "notes"));

test("rule: no screen of the app paints over his skin", () => {
  assertProperty(
    property(
      record({
        nestedNavigatorScreens: screens,
        screenOwnedAppearance: screens,
        screenOptions: record({
          contentStyle: record({ backgroundColor: constantFrom("transparent", "red") }),
        }),
      }),
      ({ nestedNavigatorScreens, screenOwnedAppearance, screenOptions }) => {
        painted.backgrounds.length = 0;
        act(() =>
          root.render(
            <ThemedStack
              nestedNavigatorScreens={nestedNavigatorScreens}
              screenOwnedAppearance={screenOwnedAppearance}
              screenOptions={screenOptions}
            />,
          ),
        );
        expect(new Set(painted.backgrounds)).toEqual(new Set(["transparent"]));
      },
    ),
  );
});
