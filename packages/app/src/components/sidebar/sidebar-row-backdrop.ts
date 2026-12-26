import { createContext, useContext } from "react";
import type { SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";

export type SidebarSurface = Extract<SidebarSurfaceBackdrop, "canvasSidebar" | "surfaceSidebar">;

const SidebarSurfaceContext = createContext<SidebarSurface>("canvasSidebar");

/** What the sidebar itself is painted with: the phone's sheet stays solid over a background. */
export const SidebarSurfaceProvider = SidebarSurfaceContext.Provider;

export function useSidebarSurface(): SidebarSurface {
  return useContext(SidebarSurfaceContext);
}

/**
 * Which surface a sidebar row is currently painting, so anything knocking out of it — the status
 * badge on a project icon — can match.
 *
 * This restates the precedence of the row style arrays, which live in three separate renderers
 * (`sidebar/workspaces`). One copy of the rule
 * here rather than three ternaries beside three stylesheets: drifting from them is how the badge
 * ends up with a halo, and a halo in one grouping mode but not the other is worse than either.
 */
export function getSidebarRowBackdrop({
  sidebar,
  isDragging = false,
  isHighlighted = false,
  selected = false,
  isHovered = false,
}: {
  /** `useSidebarSurface()`, which a row at rest shows. */
  sidebar: SidebarSurface;
  isDragging?: boolean;
  /** The press highlight is painting the row's pressed fill. */
  isHighlighted?: boolean;
  selected?: boolean;
  isHovered?: boolean;
}): SidebarSurfaceBackdrop {
  if (isDragging || isHighlighted || selected) return "surfaceSidebarSelected";
  if (isHovered) return "surfaceSidebarHover";
  return sidebar;
}
