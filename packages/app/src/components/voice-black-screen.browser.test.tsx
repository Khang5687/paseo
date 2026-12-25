import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  record,
} from "fast-check";
import React, { act, useEffect, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { StatusBar } from "react-native";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createRegistriesRoot } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { VoiceBlackScreen } from "./voice-black-screen";

/**
 * Android's two windows: the app's, and the dialog the black screen is. React Native hides the
 * status bar on the windows there are at that moment, so a dialog that comes later keeps its own.
 */
const android = vi.hoisted(() => ({
  opensAfterMs: 0,
  isBarHidden: { app: false, dialog: null as boolean | null },
}));

vi.mock("@/components/ui/modal", () => ({
  Modal: ({ children, onShow }: { children: ReactNode; onShow?: () => void }) => {
    useEffect(() => {
      const timer = setTimeout(() => {
        android.isBarHidden.dialog = false;
        onShow?.();
      }, android.opensAfterMs);
      return () => {
        clearTimeout(timer);
        android.isBarHidden.dialog = null;
      };
    }, [onShow]);
    return <div>{children}</div>;
  },
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(StatusBar, "setHidden").mockImplementation((hidden) => {
    android.isBarHidden.app = hidden;
    if (android.isBarHidden.dialog !== null) android.isBarHidden.dialog = hidden;
  });
  container = document.body.appendChild(document.createElement("div"));
  root = createRegistriesRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const noWake = () => {};

test("rule: the black voice screen has no clock and battery on it, and they are back after it", async () => {
  await assertProperty(
    asyncProperty(
      array(
        record({
          label: constantFrom(undefined, "Asleep while the agent works"),
          opensAfterMs: integer({ min: 0, max: 8 }),
          staysMs: integer({ min: 0, max: 16 }),
        }),
        { minLength: 1, maxLength: 4 },
      ),
      async (times) => {
        for (const { label, opensAfterMs, staysMs } of times) {
          android.opensAfterMs = opensAfterMs;
          act(() =>
            root.render(
              <I18nextProvider i18n={i18n}>
                <VoiceBlackScreen label={label} onWake={noWake} />
              </I18nextProvider>,
            ),
          );
          await act(() => new Promise<void>((resolve) => setTimeout(resolve, staysMs)));
          // `null`: he woke it before the phone had opened the dialog.
          expect(android.isBarHidden.dialog).not.toBe(false);
          act(() => root.render(null));
          expect(android.isBarHidden.app).toBe(false);
        }
      },
    ),
  );
});
