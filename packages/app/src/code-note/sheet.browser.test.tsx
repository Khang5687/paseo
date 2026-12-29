import React, { act } from "react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import type { CodeNoteTarget } from "./model";
import { CodeNoteSheet } from "./sheet";
import type { CodeNoteFlow } from "./use-code-note";

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 1280, height: 432 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

function noop() {}

const TARGET: CodeNoteTarget = {
  path: "src/long.ts",
  source: "diff",
  lines: Array.from({ length: 9 }, (_, index) => ({
    kind: "add",
    number: index + 1,
    text: `export const line${index + 1} = ${index + 1};`,
  })),
};
const FLOW: CodeNoteFlow = {
  target: TARGET,
  open: noop,
  close: noop,
  add: noop,
  circle: { onCircle: noop, open: true },
};

function NoteBox() {
  return (
    <KeyboardRoot>
      <PortalProvider>
        <BottomSheetModalProvider>
          <CodeNoteSheet flow={FLOW} />
          <PortalHost name="modal" />
        </BottomSheetModalProvider>
      </PortalProvider>
    </KeyboardRoot>
  );
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function find(testID: string): HTMLElement {
  const found = document.querySelector(`[data-testid="${testID}"]`);
  if (!(found instanceof HTMLElement)) throw new Error(`Nothing rendered as ${testID}`);
  return found;
}

// 432 is what a 1280x800 tablet has left with its keyboard up.
it.each([432, 800])("shows two rows of the note above the buttons at height %i", async (height) => {
  await page.viewport(1280, height);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
          <ViewportProvider>
            <CoreRegistriesProvider>
              <NoteBox />
            </CoreRegistriesProvider>
          </ViewportProvider>
        </SafeAreaProvider>
      </I18nextProvider>,
    ),
  );

  const input = find("code-note-input");
  const add = find("code-note-add").getBoundingClientRect();
  const shown = input.getBoundingClientRect();
  const rowHeight = Number.parseFloat(getComputedStyle(input).lineHeight);
  expect(shown.height).toBeGreaterThanOrEqual(rowHeight * 2);
  expect(shown.bottom).toBeLessThanOrEqual(add.top);
  expect(add.bottom).toBeLessThanOrEqual(height);
  expect(find("code-note-lines").getBoundingClientRect().height).toBeGreaterThan(rowHeight);
});
