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
 * A finger's drag of the panel's edge on the web, read from touch events and not from a gesture:
 * the sidebar's rows stop the pointer events a gesture needs. Touch events also let a sideways drag
 * keep the browser from scrolling what lies under the grip, while one that goes down still scrolls.
 */
export function usePanelGrab(
  panelRef: RefObject<View | null>,
  { edge, enabled, grabs, touch: drag }: EdgeResize,
): void {
  const grabbable = enabled && grabs === "panel";
  useEffect(() => {
    const panel = panelRef.current as unknown as HTMLElement | null;
    if (!grabbable || !panel) return;
    let from: { x: number; y: number; target: EventTarget } | null = null;
    let resizing = false;
    const finish = (success: boolean) => {
      from = null;
      if (!resizing) return;
      resizing = false;
      drag.end(success);
    };
    const handleStart = (event: TouchEvent) => {
      // A second finger makes it another gesture.
      finish(false);
      const [touch] = event.touches;
      if (event.touches.length > 1 || !isOnGrip(touch, panel, edge)) return;
      from = { x: touch.clientX, y: touch.clientY, target: touch.target };
    };
    const handleMove = (event: TouchEvent) => {
      if (!from) return;
      const [touch] = event.touches;
      if (!resizing) {
        const acrossBy = Math.abs(touch.clientX - from.x);
        const alongBy = Math.abs(touch.clientY - from.y);
        if (Math.max(acrossBy, alongBy) < RESIZE_ACTIVATION_OFFSET) return;
        // Once the browser scrolls, the touch is its own.
        if (alongBy >= acrossBy || !event.cancelable) {
          from = null;
          return;
        }
        resizing = true;
        drag.start(from.x);
      }
      if (event.cancelable) event.preventDefault();
      drag.move(touch.clientX);
    };
    const handleEnd = (event: TouchEvent) => {
      // Keeps a drag that started on a button from pressing it.
      if (resizing && event.cancelable) event.preventDefault();
      finish(true);
    };
    const handleCancel = () => finish(false);
    // A row that was picked up to be moved takes the finger for itself.
    const handleCapture = (event: PointerEvent) => {
      if (from && event.target !== from.target) finish(false);
    };
    panel.addEventListener("touchstart", handleStart, { passive: true });
    panel.addEventListener("touchmove", handleMove, { passive: false });
    panel.addEventListener("touchend", handleEnd, { passive: false });
    panel.addEventListener("touchcancel", handleCancel);
    panel.addEventListener("gotpointercapture", handleCapture);
    return () => {
      panel.removeEventListener("touchstart", handleStart);
      panel.removeEventListener("touchmove", handleMove);
      panel.removeEventListener("touchend", handleEnd);
      panel.removeEventListener("touchcancel", handleCancel);
      panel.removeEventListener("gotpointercapture", handleCapture);
      finish(false);
    };
  }, [drag, edge, grabbable, panelRef]);
}
