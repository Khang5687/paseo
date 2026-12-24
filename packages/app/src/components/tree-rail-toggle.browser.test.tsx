import React, { useCallback, useState } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { assert as assertProperty, boolean, nat, property } from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TreeRailToggle } from "./tree-rail-toggle";

afterEach(cleanup);

function Panel({ startsOpen }: { startsOpen: boolean }) {
  const [isOpen, setIsOpen] = useState(startsOpen);
  const toggle = useCallback(() => setIsOpen((open) => !open), []);
  return <TreeRailToggle visible={isOpen} testID="tree-toggle" onToggle={toggle} />;
}

it("rule: a screen reader hears if the folder tree is open after every press of its button", () => {
  assertProperty(
    property(boolean(), nat({ max: 6 }), (startsOpen, presses) => {
      // The run before may have failed with its panel still on the page.
      cleanup();
      const { getByTestId } = render(<Panel startsOpen={startsOpen} />);
      const button = getByTestId("tree-toggle");
      for (let press = 0; press <= presses; press += 1) {
        const isOpen = startsOpen === (press % 2 === 0);
        // Pressed is the word for a button; browsers drop "selected" on one.
        expect(button.getAttribute("aria-pressed")).toBe(String(isOpen));
        expect(button.hasAttribute("aria-selected")).toBe(false);
        fireEvent.click(button);
      }
    }),
    { numRuns: 25 },
  );
});

describe("TreeRailToggle", () => {
  it("marks an open rail as a pressed button, never as selected", () => {
    const { getByTestId, rerender } = render(
      <TreeRailToggle visible testID="tree-toggle" onToggle={vi.fn()} />,
    );
    const button = getByTestId("tree-toggle");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    // aria-selected is not allowed on a button (axe aria-allowed-attr).
    expect(button.hasAttribute("aria-selected")).toBe(false);

    rerender(<TreeRailToggle visible={false} testID="tree-toggle" onToggle={vi.fn()} />);
    expect(getByTestId("tree-toggle").getAttribute("aria-pressed")).toBe("false");
    expect(getByTestId("tree-toggle").hasAttribute("aria-selected")).toBe(false);
  });
});
