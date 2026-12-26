import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { setComfortParts } from "@/appearance/comfort";
import { NO_COMFORT_PARTS } from "@/appearance/comfort/settings";
import { createRegistriesRoot } from "@/core-actions/testing";
import {
  createNativePointerCapabilitiesSource,
  PointerCapabilitiesProvider,
} from "@/hooks/pointer-capabilities";
import { Button } from "./button";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  host.style.padding = "40px";
  host.style.width = "200px";
  document.body.append(host);
  root = createRegistriesRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
    setComfortParts(NO_COMFORT_PARTS);
  });
  host.remove();
});

function renderOnTouch(children: ReactNode): void {
  act(() =>
    root.render(
      <PointerCapabilitiesProvider value={createNativePointerCapabilitiesSource()}>
        {children}
      </PointerCapabilitiesProvider>,
    ),
  );
}

function setBiggerButtons(biggerButtons: boolean): void {
  act(() => setComfortParts({ ...NO_COMFORT_PARTS, biggerButtons }));
}

/** Whether a press this far above and below the button's drawn box still lands on it. */
function reaches(distance: number): boolean {
  const button = page.getByRole("button", { name: "Save" }).element();
  const box = button.getBoundingClientRect();
  const x = box.left + box.width / 2;
  return [box.top - distance, box.bottom + distance].every((y) =>
    button.contains(document.elementFromPoint(x, y)),
  );
}

it("gives a small button more room on touch, and only while bigger buttons are on", () => {
  const onPress = vi.fn();
  renderOnTouch(
    <Button size="sm" onPress={onPress}>
      Save
    </Button>,
  );
  const drawn = page.getByRole("button", { name: "Save" }).element().getBoundingClientRect().height;
  expect(reaches(5)).toBe(false);

  setBiggerButtons(true);
  expect(reaches(5)).toBe(true);
  expect(reaches(7)).toBe(false);
  expect(page.getByRole("button", { name: "Save" }).element().getBoundingClientRect().height).toBe(
    drawn,
  );

  setBiggerButtons(false);
  expect(reaches(5)).toBe(false);
});

it("leaves a small button alone for a mouse", () => {
  act(() => root.render(<Button size="sm">Save</Button>));
  setBiggerButtons(true);

  expect(reaches(5)).toBe(false);
});
