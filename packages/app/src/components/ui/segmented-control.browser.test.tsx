import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SegmentedControl } from "./segmented-control";

afterEach(cleanup);

describe("SegmentedControl", () => {
  it("marks the selected segment via aria-pressed in the default variant", () => {
    const { getByTestId } = render(
      <SegmentedControl
        testID="mode-picker"
        value="form"
        onValueChange={vi.fn()}
        options={[
          { value: "form", label: "Form", testID: "mode-form" },
          { value: "uri", label: "URI", testID: "mode-uri" },
        ]}
      />,
    );

    const selected = getByTestId("mode-form");
    const unselected = getByTestId("mode-uri");

    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(unselected.getAttribute("aria-pressed")).toBe("false");
    // aria-selected is not allowed on a button (axe aria-allowed-attr).
    expect(selected.hasAttribute("aria-selected")).toBe(false);
    expect(unselected.hasAttribute("aria-selected")).toBe(false);
  });

  it("calls onValueChange only when clicking an enabled unselected segment", () => {
    const onValueChange = vi.fn();
    const { getByTestId } = render(
      <SegmentedControl
        testID="mode-picker"
        value="form"
        onValueChange={onValueChange}
        options={[
          { value: "form", label: "Form", testID: "mode-form" },
          { value: "uri", label: "URI", testID: "mode-uri" },
          { value: "ssh", label: "SSH", testID: "mode-ssh", disabled: true },
        ]}
      />,
    );

    fireEvent.click(getByTestId("mode-form"));
    expect(onValueChange).not.toHaveBeenCalled();

    fireEvent.click(getByTestId("mode-ssh"));
    expect(onValueChange).not.toHaveBeenCalled();

    fireEvent.click(getByTestId("mode-uri"));
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith("uri");
  });

  it("marks aria-pressed and selects segments in the pills variant", () => {
    const onValueChange = vi.fn();
    const onOptionLayout = vi.fn();
    const { getByTestId } = render(
      <SegmentedControl
        variant="pills"
        size="sm"
        testID="filter-tabs"
        value="all"
        onValueChange={onValueChange}
        onOptionLayout={onOptionLayout}
        options={[
          { value: "all", label: "All", testID: "tab-all" },
          { value: "actions", label: "Actions", testID: "tab-actions" },
        ]}
      />,
    );

    const selected = getByTestId("tab-all");
    const unselected = getByTestId("tab-actions");

    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(unselected.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(unselected);
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith("actions");
  });
});
