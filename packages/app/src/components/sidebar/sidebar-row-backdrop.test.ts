import { describe, expect, it } from "vitest";
import { getSidebarRowBackdrop } from "./sidebar-row-backdrop";

describe("getSidebarRowBackdrop", () => {
  it("keeps selected rows on the selected surface while hovered", () => {
    expect(
      getSidebarRowBackdrop({ sidebar: "canvasSidebar", selected: true, isHovered: true }),
    ).toBe("surfaceSidebarSelected");
  });

  it("shows the sidebar's own surface at rest", () => {
    expect(getSidebarRowBackdrop({ sidebar: "canvasSidebar" })).toBe("canvasSidebar");
    expect(getSidebarRowBackdrop({ sidebar: "surfaceSidebar" })).toBe("surfaceSidebar");
  });

  it("uses the hover surface for an unselected hovered row", () => {
    expect(getSidebarRowBackdrop({ sidebar: "canvasSidebar", isHovered: true })).toBe(
      "surfaceSidebarHover",
    );
  });

  it("uses the selected sidebar surface when pressed or dragging", () => {
    expect(getSidebarRowBackdrop({ sidebar: "canvasSidebar", isHighlighted: true })).toBe(
      "surfaceSidebarSelected",
    );
    expect(getSidebarRowBackdrop({ sidebar: "canvasSidebar", isDragging: true })).toBe(
      "surfaceSidebarSelected",
    );
  });
});
