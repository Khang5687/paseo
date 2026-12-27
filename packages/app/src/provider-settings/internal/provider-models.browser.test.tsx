import {
  assert as assertProperty,
  constant,
  constantFrom,
  integer,
  property,
  record,
  string,
} from "fast-check";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createRegistriesRoot } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { CustomModelRow, DiscoveredModelRow } from "./provider-models";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRegistriesRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// Ids as providers send them: one long word, which cannot wrap.
const word = string({
  unit: constantFrom("a", "M", "-", "/", "4", "ộ"),
  minLength: 1,
  maxLength: 160,
  size: "max",
});

const toggles = {
  disabledModelIds: [],
  state: { pending: {}, error: null },
  onToggle: () => Promise.resolve(),
};
const doNothing = () => {};

test("rule: the switch of every model stands whole at the end of its row, however long its name", () => {
  assertProperty(
    property(
      integer({ min: 280, max: 1200 }),
      record(
        { id: word, label: word, provider: constant("p"), description: word },
        { requiredKeys: ["id", "label", "provider"] },
      ),
      (width, model) => {
        container.style.width = `${width}px`;
        act(() =>
          root.render(
            <I18nextProvider i18n={i18n}>
              <ViewportProvider>
                <DiscoveredModelRow first={false} model={model} toggles={toggles} />
                <CustomModelRow deleting={false} first={false} model={model} onDelete={doNothing} />
              </ViewportProvider>
            </I18nextProvider>,
          ),
        );
        const controls = [
          ...container.querySelectorAll('[role="switch"], [role="button"], button'),
        ];
        expect(controls.length).toBeGreaterThanOrEqual(2);
        for (const control of controls) {
          const { left, right, width: size } = control.getBoundingClientRect();
          expect(size).toBeGreaterThanOrEqual(16);
          expect(right).toBeLessThanOrEqual(width);
          expect(left).toBeGreaterThan(width / 2);
        }
      },
    ),
  );
});
