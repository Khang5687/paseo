import { useCallback, useMemo, useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import { Gesture, type GestureType } from "react-native-gesture-handler";
import { useSharedValue, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { useStableEvent } from "@/hooks/use-stable-event";
import {
  HANDLE_SLOP,
  isLevelWithGrip,
  RESIZE_ACTIVATION_OFFSET,
  RESIZE_FAIL_OFFSET,
  resolveEdgeGrabStrip,
  type ResizeEdge,
} from "./geometry";

export interface EdgeResizeInput {
  /** The side of the panel that moves. */
  edge: ResizeEdge;
  /** The panel's settled width. */
  width: number;
  enabled: boolean;
  /** The width a requested width turns into under the current limits. Must be a worklet. */
  clampWidth: (requestedWidth: number) => number;
  /** Called once, when a drag ends on a width that differs. */
  onResize: (width: number) => void;
}

export interface EdgeTouchDrag {
  /** A finger landed on the grip. */
  land: () => void;
  /** Whether something in the panel took the finger since it landed. */
  isTaken: () => boolean;
  /** The finger landed at window x `from` and has moved far enough sideways to resize. */
  start: (from: number) => void;
  move: (x: number) => void;
  /** `success` is false for a drag that was taken away, which writes nothing. */
  end: (success: boolean) => void;
}

export interface EdgeResize {
  edge: ResizeEdge;
  /** The settled width, which the panel draws while no drag owns it. */
  width: number;
  enabled: boolean;
  /**
   * What a drag starts on. A mouse grabs the handle. A finger drags the panel itself, from the
   * strip under the grip: a grip that took the touch would keep taps from the buttons below it.
   */
  grabs: "handle" | "panel";
  /** For the handle with a mouse, and for the panel on native. */
  gesture: GestureType;
  /** The same drag of the panel for the web, reported by `usePanelGrab`. */
  touch: EdgeTouchDrag;
  /** Lets go of the finger that is down; see `useYieldEdge`. */
  yieldFinger: () => void;
  /** Reports the panel's size, which places the strip a finger can grab. */
  onPanelLayout: (event: LayoutChangeEvent) => void;
  /**
   * The handle is held. A mouse holds it from the press on; a finger once it drags, since until
   * then the touch may be a tap on what lies under the grip.
   */
  pressed: boolean;
  /** A drag owns the width: draw `dragWidth` instead of the settled width. */
  dragging: boolean;
  dragWidth: SharedValue<number>;
}

/**
 * Dragging one edge of a panel. React stays idle while the pointer moves: the live width is a
 * shared value, and the settled width is reported when the drag ends.
 *
 * A drag owns the panel until the settled width changes under it or resizing is disabled; after
 * that it shows nothing and writes nothing. Disabling also lets go of a held handle. Limits are applied on every move and again at release,
 * so one that changes mid-drag binds the written width.
 */
export function useEdgeResize({
  edge,
  width,
  enabled,
  clampWidth,
  onResize,
}: EdgeResizeInput): EdgeResize {
  const grabs = usePointerCapabilities().finePointer ? "handle" : "panel";
  const panelHeight = useSharedValue(0);
  const onPanelLayout = useCallback(
    (event: LayoutChangeEvent) => {
      panelHeight.value = event.nativeEvent.layout.height;
    },
    [panelHeight],
  );
  const dragWidth = useSharedValue(width);
  const pressX = useSharedValue(0);
  const taken = useSharedValue(false);
  /** The settled width the current drag started from. */
  const baseWidth = useSharedValue(width);
  const [pressed, setPressed] = useState(false);
  const [draggedFrom, setDraggedFrom] = useState<number | null>(null);
  // Disabling removes the handle, and with it the gesture that would have reported the release.
  if (!enabled && (pressed || draggedFrom !== null)) {
    setPressed(false);
    setDraggedFrom(null);
  }
  const dragging = draggedFrom === width;

  const press = useCallback(() => setPressed(true), []);
  // Stable, so a release reads the latest limits and settled width even when the gesture's
  // callbacks were built by an earlier render.
  const commit = useStableEvent((draggedWidth: number, startWidth: number, success: boolean) => {
    const nextWidth = clampWidth(draggedWidth);
    if (success && startWidth === width && nextWidth !== width) onResize(nextWidth);
    setDraggedFrom(null);
  });
  const release = useCallback(() => {
    setPressed(false);
    setDraggedFrom(null);
  }, []);

  // Measured from the press, so the edge stays under the pointer: Gesture Handler resets web
  // translation when the pan activates.
  const follow = useCallback(
    (x: number) => {
      "worklet";
      // Dragging right widens a panel by its right edge and narrows one by its left edge.
      const growth = edge === "right" ? 1 : -1;
      dragWidth.value = clampWidth(baseWidth.value + growth * (x - pressX.value));
    },
    [baseWidth, clampWidth, dragWidth, edge, pressX],
  );

  const yieldFinger = useCallback(() => {
    taken.value = true;
  }, [taken]);
  const land = useCallback(() => {
    taken.value = false;
  }, [taken]);
  const isTaken = useCallback(() => taken.value, [taken]);
  const start = useStableEvent((from: number) => {
    pressX.value = from;
    baseWidth.value = width;
    dragWidth.value = width;
    press();
    setDraggedFrom(width);
  });
  const move = useStableEvent(follow);
  const end = useStableEvent((success: boolean) => {
    commit(dragWidth.value, baseWidth.value, success);
    release();
  });
  const touch = useMemo(
    () => ({ land, isTaken, start, move, end }),
    [end, isTaken, land, move, start],
  );

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .onBegin((event) => {
        pressX.value = event.absoluteX;
        if (grabs === "handle") scheduleOnRN(press);
      })
      // Movement across the handle only, so a finger dragging down the touch grip scrolls the
      // panel instead of resizing.
      .activeOffsetX([-RESIZE_ACTIVATION_OFFSET, RESIZE_ACTIVATION_OFFSET])
      .onStart((event) => {
        baseWidth.value = width;
        follow(event.absoluteX);
        if (grabs === "panel") scheduleOnRN(press);
        scheduleOnRN(setDraggedFrom, width);
      })
      .onUpdate((event) => {
        follow(event.absoluteX);
      })
      .onEnd((_event, success) => {
        scheduleOnRN(commit, dragWidth.value, baseWidth.value, success);
      })
      .onFinalize(() => {
        scheduleOnRN(release);
      });
    if (grabs === "handle") {
      return pan
        .enabled(enabled)
        .failOffsetY([-RESIZE_FAIL_OFFSET, RESIZE_FAIL_OFFSET])
        .hitSlop({ left: HANDLE_SLOP, right: HANDLE_SLOP, top: 0, bottom: 0 });
    }
    return (
      pan
        // As far down as across, so a scroll that leans stays a scroll.
        .failOffsetY([-RESIZE_ACTIVATION_OFFSET, RESIZE_ACTIVATION_OFFSET])
        // A second finger would move the middle point, and the width with it.
        .maxPointers(1)
        .hitSlop(resolveEdgeGrabStrip(edge))
        .onTouchesDown((event, stateManager) => {
          if (event.numberOfTouches !== 1) return;
          taken.value = false;
          // Decided here and not by `.enabled()`: on Android a handler that was disabled and enabled
          // again stays dead (RNGH 2.32), and a panel changes between dock and overlay while mounted.
          if (!enabled || !isLevelWithGrip(event.allTouches[0].y, panelHeight.value)) {
            stateManager.fail();
          }
        })
        // Runs before the pan looks at the same move, so a taken finger never starts a resize.
        .onTouchesMove((_event, stateManager) => {
          if (taken.value) stateManager.fail();
        })
    );
  }, [
    baseWidth,
    commit,
    dragWidth,
    edge,
    enabled,
    follow,
    grabs,
    panelHeight,
    press,
    pressX,
    release,
    taken,
    width,
  ]);

  return {
    edge,
    width,
    enabled,
    grabs,
    gesture,
    touch,
    yieldFinger,
    onPanelLayout,
    pressed,
    dragging,
    dragWidth,
  };
}
