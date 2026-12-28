import { useEffect, type RefObject } from "react";
import type { View } from "react-native";
import {
  HANDLE_SLOP,
  isLevelWithGrip,
  RESIZE_ACTIVATION_OFFSET,
  TOUCH_HANDLE_WIDTH,
  type ResizeEdge,
} from "./geometry";
import type { EdgeResize } from "./use-edge-resize";

function isOnGrip(touch: Touch, panel: HTMLElement, edge: ResizeEdge): boolean {
  const box = panel.getBoundingClientRect();
  const fromEdge = edge === "left" ? touch.clientX - box.left : box.right - touch.clientX;
  return (
    fromEdge <= TOUCH_HANDLE_WIDTH + HANDLE_SLOP &&
    isLevelWithGrip(touch.clientY - box.top, box.height)
  );
}

/**
 * Keeps a drag on the panel itself from being taken by the browser. A touch that moves sideways
 * would scroll what lies under the grip, which ends the gesture with a `pointercancel`; one that
 * moves down still scrolls. The click a mouse sends after its drag is dropped.
 */
export function usePanelGrab(
  panelRef: RefObject<View | null>,
  { edge, enabled, grabs, dragging }: EdgeResize,
): void {
  const grabbable = enabled && grabs === "panel";
  useEffect(() => {
    const panel = panelRef.current as unknown as HTMLElement | null;
    if (!grabbable || !panel) return;
    let start: { x: number; y: number } | null = null;
    let sideways = false;
    const handleStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      sideways = false;
      start =
        event.touches.length === 1 && isOnGrip(touch, panel, edge)
          ? { x: touch.clientX, y: touch.clientY }
          : null;
    };
    const handleMove = (event: TouchEvent) => {
      if (!start) return;
      if (!sideways) {
        const acrossBy = Math.abs(event.touches[0].clientX - start.x);
        const alongBy = Math.abs(event.touches[0].clientY - start.y);
        if (Math.max(acrossBy, alongBy) < RESIZE_ACTIVATION_OFFSET) return;
        sideways = acrossBy > alongBy;
        if (!sideways) {
          start = null;
          return;
        }
      }
      if (event.cancelable) event.preventDefault();
    };
    panel.addEventListener("touchstart", handleStart, { passive: true });
    panel.addEventListener("touchmove", handleMove, { passive: false });
    return () => {
      panel.removeEventListener("touchstart", handleStart);
      panel.removeEventListener("touchmove", handleMove);
    };
  }, [edge, grabbable, panelRef]);

  const draggingPanel = dragging && grabs === "panel";
  useEffect(() => {
    if (!draggingPanel) return;
    const dropClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("click", dropClick, true);
    // The click follows the release in the same task.
    return () => {
      setTimeout(() => window.removeEventListener("click", dropClick, true), 0);
    };
  }, [draggingPanel]);
}
