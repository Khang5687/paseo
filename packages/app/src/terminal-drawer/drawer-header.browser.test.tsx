import { cleanup, render } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  integer,
  property,
  record,
} from "fast-check";
import { afterEach, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { DrawerHeader } from "./drawer-header";
import type { DrawerTerminal } from "./model";

void testI18n;

interface ShownHeader {
  width: number;
  names: readonly string[];
  fullScreen: boolean;
}

const noop = vi.fn();
const COMPACT_BELOW = 768;

/** The drawer's row at one width, and the boxes of its buttons from left to right. */
function buttonBoxes({ width, names, fullScreen }: ShownHeader): DOMRect[] {
  const compact = width < COMPACT_BELOW;
  const terminals = names.map((name, index) => ({ id: `t${index}`, name }) as DrawerTerminal);
  const frame = document.createElement("div");
  frame.style.width = `${width}px`;
  document.body.append(frame);
  const { getByTestId } = render(
    <DrawerHeader
      terminals={terminals}
      activeTerminalId={terminals.at(-1)?.id ?? null}
      compact={compact}
      isCreating={false}
      maximized={false}
      onSelect={noop}
      onAdd={noop}
      onCloseActive={noop}
      onPopOutActive={noop}
      onToggleMaximized={noop}
      onHide={noop}
      onShowChat={compact && fullScreen ? noop : undefined}
    />,
    { container: frame },
  );
  return ["new", "pop-out", "kill", "hide"].map((name) =>
    getByTestId(`terminal-drawer-${name}`).getBoundingClientRect(),
  );
}

function expectButtonsInReach(shown: ShownHeader): void {
  const boxes = buttonBoxes(shown);
  const left = document.body.getBoundingClientRect().left;
  let previousEnd = left;
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(20);
    expect(box.left).toBeGreaterThanOrEqual(previousEnd - 0.5);
    previousEnd = box.right;
  }
  expect(previousEnd).toBeLessThanOrEqual(left + shown.width + 0.5);
  cleanup();
  document.body.replaceChildren();
}

afterEach(cleanup);

it("rule: + and the other buttons of the terminal drawer are on the screen, however many terminals there are", () => {
  assertProperty(
    property(
      record({
        width: integer({ min: 320, max: 1700 }),
        names: array(constantFrom("npm test", "proj", "a very long command that fills the tab"), {
          maxLength: 12,
        }),
        fullScreen: boolean(),
      }),
      expectButtonsInReach,
    ),
    { numRuns: 25 },
  );
});

it("keeps + on a phone's screen with ten terminals", () => {
  const names = Array.from({ length: 10 }, (_, index) => `npm run job-${index}`);
  expectButtonsInReach({ width: 390, names, fullScreen: true });
});
