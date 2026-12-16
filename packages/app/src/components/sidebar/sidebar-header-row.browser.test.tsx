import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidebarHeaderRow } from "./sidebar-header-row";

afterEach(cleanup);

describe("SidebarHeaderRow", () => {
  it("marks the open row as the current page, never with aria-selected on a button", () => {
    const { getByTestId } = render(
      <>
        <SidebarHeaderRow icon={null} label="Notes" onPress={vi.fn()} isActive testID="open" />
        <SidebarHeaderRow icon={null} label="Spend" onPress={vi.fn()} testID="closed" />
      </>,
    );

    const open = getByTestId("open");
    const closed = getByTestId("closed");

    expect(open.getAttribute("role")).toBe("button");
    expect(open.getAttribute("aria-current")).toBe("page");
    expect(closed.hasAttribute("aria-current")).toBe(false);
    expect(open.hasAttribute("aria-selected")).toBe(false);
    expect(closed.hasAttribute("aria-selected")).toBe(false);
  });
});
