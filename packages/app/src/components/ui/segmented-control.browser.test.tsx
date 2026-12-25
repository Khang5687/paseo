import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { assert as assertProperty, constantFrom, integer, nat, property } from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SegmentedControl } from "./segmented-control";

afterEach(cleanup);

it("rule: a screen reader says which choice is on, in a way a button may carry", () => {
  assertProperty(
    property(
      integer({ min: 2, max: 5 }),
      nat(4),
      constantFrom("track", "pills"),
      (count, picked, variant) => {
        cleanup();
        const values = Array.from({ length: count }, (_, index) => `choice-${index}`);
        const { getByTestId } = render(
          <SegmentedControl
            variant={variant}
            value={values[picked % count]!}
            onValueChange={vi.fn()}
            options={values.map((value) => ({ value, label: value, testID: value }))}
          />,
        );
        const buttons = values.map((value) => getByTestId(value));
        expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(
          values.map((_, index) => String(index === picked % count)),
        );
        expect(buttons.filter((button) => button.hasAttribute("aria-selected"))).toEqual([]);
      },
    ),
  );
});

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
