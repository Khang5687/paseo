import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TreeRailToggle } from "./tree-rail-toggle";

afterEach(cleanup);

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
