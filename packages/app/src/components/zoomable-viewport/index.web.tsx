import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ViewportPoint, ViewportTransform } from "./geometry";
import { ViewportToolbar } from "./toolbar";
import type { ZoomableViewportProps } from "./types";
import { DEFAULT_MAX_SCALE, DEFAULT_MIN_SCALE, useDesktopViewport } from "./use-desktop-viewport";

interface DragGesture {
  type: "drag";
  pointerId: number;
  startPoint: ViewportPoint;
  startTransform: ViewportTransform;
}

interface PinchGesture {
  type: "pinch";
  distance: number;
  midpoint: ViewportPoint;
}

type ActiveGesture = DragGesture | PinchGesture;

function midpoint(points: ViewportPoint[]): ViewportPoint {
  return {
    x: (points[0].x + points[1].x) / 2,
    y: (points[0].y + points[1].y) / 2,
  };
}

/** Where a pointer is on the canvas. */
function canvasPoint(event: React.MouseEvent<HTMLDivElement>): ViewportPoint {
  const bounds = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function distance(points: ViewportPoint[]): number {
  return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
}

function preventDragStart(event: React.DragEvent<HTMLDivElement>): void {
  event.preventDefault();
}

export function ZoomableViewport({
  contentSize,
  children,
  actions = [],
  controls = "auto",
  accessibilityLabel,
  fit,
  maxScale = DEFAULT_MAX_SCALE,
  minScale = DEFAULT_MIN_SCALE,
  onPressOutsideContent,
  onPress,
  doubleTapScale,
  panes,
  style,
  testID,
  wheelActivation = "modifier",
  canvasHeight,
}: ZoomableViewportProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const pointersRef = useRef(new Map<number, ViewportPoint>());
  const gestureRef = useRef<ActiveGesture | null>(null);
  const suppressClickRef = useRef(false);
  const {
    setCanvas,
    fittedContent,
    transform,
    snapshotTransform,
    reset,
    doubleTapAt,
    zoomByWheel,
    zoomIn,
    zoomOut,
    panFrom,
    pinchStep,
    isPointInsideContent,
    canPan,
    canPanAtCurrentTransform,
  } = useDesktopViewport({ contentSize, fit, maxScale, minScale, panes, doubleTapScale });
  const [isDragging, setIsDragging] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocusWithin, setIsFocusWithin] = useState(false);
  const [hasTouchInput, setHasTouchInput] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width <= 0 || entry.contentRect.height <= 0) return;
      setCanvas({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [setCanvas]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const activeCanvas = canvas;
    function zoomWithWheel(event: WheelEvent) {
      const hasModifier = event.ctrlKey || event.metaKey;
      if (wheelActivation === "modifier" && !hasModifier) return;
      event.preventDefault();
      const bounds = activeCanvas.getBoundingClientRect();
      zoomByWheel(event.deltaY, {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      });
    }
    activeCanvas.addEventListener("wheel", zoomWithWheel, { passive: false });
    return () => activeCanvas.removeEventListener("wheel", zoomWithWheel);
  }, [wheelActivation, zoomByWheel]);

  const beginPointer = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (event.pointerType !== "mouse") setHasTouchInput(true);
      if (pointersRef.current.size === 0) suppressClickRef.current = false;
      event.currentTarget.setPointerCapture(event.pointerId);
      pointersRef.current.set(event.pointerId, canvasPoint(event));
      const points = Array.from(pointersRef.current.values());
      if (points.length >= 2) {
        gestureRef.current = {
          type: "pinch",
          distance: distance(points),
          midpoint: midpoint(points),
        };
        setIsDragging(true);
        return;
      }
      gestureRef.current = {
        type: "drag",
        pointerId: event.pointerId,
        startPoint: points[0],
        startTransform: snapshotTransform(),
      };
      setIsDragging(canPanAtCurrentTransform());
    },
    [canPanAtCurrentTransform, snapshotTransform],
  );

  const movePointer = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!pointersRef.current.has(event.pointerId)) return;
      const point = canvasPoint(event);
      pointersRef.current.set(event.pointerId, point);
      const gesture = gestureRef.current;
      const points = Array.from(pointersRef.current.values());
      if (gesture?.type === "pinch" && points.length >= 2) {
        suppressClickRef.current = true;
        const nextMidpoint = midpoint(points);
        const nextDistance = distance(points);
        pinchStep(
          {
            x: nextMidpoint.x - gesture.midpoint.x,
            y: nextMidpoint.y - gesture.midpoint.y,
          },
          nextDistance / gesture.distance,
          nextMidpoint,
        );
        gestureRef.current = { type: "pinch", distance: nextDistance, midpoint: nextMidpoint };
        return;
      }
      if (gesture?.type !== "drag" || gesture.pointerId !== event.pointerId) return;
      const delta = { x: point.x - gesture.startPoint.x, y: point.y - gesture.startPoint.y };
      if (Math.hypot(delta.x, delta.y) > 3) suppressClickRef.current = true;
      panFrom(gesture.startTransform, delta);
    },
    [panFrom, pinchStep],
  );

  const endPointer = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      pointersRef.current.delete(event.pointerId);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      const remaining = Array.from(pointersRef.current.entries());
      if (remaining.length === 1) {
        const [pointerId, point] = remaining[0];
        gestureRef.current = {
          type: "drag",
          pointerId,
          startPoint: point,
          startTransform: snapshotTransform(),
        };
        setIsDragging(canPanAtCurrentTransform());
        return;
      }
      gestureRef.current = null;
      setIsDragging(false);
    },
    [canPanAtCurrentTransform, snapshotTransform],
  );

  const handleCanvasClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      if (onPress) {
        onPress();
        return;
      }
      if (onPressOutsideContent && !isPointInsideContent(canvasPoint(event))) {
        onPressOutsideContent();
      }
    },
    [isPointInsideContent, onPress, onPressOutsideContent],
  );
  const handleDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!onPress) doubleTapAt(canvasPoint(event));
    },
    [doubleTapAt, onPress],
  );

  const renderedCanvasStyle = useMemo<React.CSSProperties>(() => {
    let cursor: React.CSSProperties["cursor"] = "default";
    if (canPan) cursor = isDragging ? "grabbing" : "grab";
    const placement: React.CSSProperties =
      canvasHeight === undefined
        ? { position: "absolute", inset: 0 }
        : { position: "relative", height: canvasHeight };
    return { ...canvasDomStyle, ...placement, cursor };
  }, [canPan, canvasHeight, isDragging]);
  const renderedContentStyle = useMemo<React.CSSProperties>(
    () => ({
      ...contentDomStyle,
      // Whole pixels: the browser rounds a part of one either way, so two contents that zoom as one
      // would come out unlike.
      width: Math.round(fittedContent?.width ?? 0),
      height: Math.round(fittedContent?.height ?? 0),
      transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
    }),
    [fittedContent, transform],
  );
  const frame = (content: ReactNode) => <div style={renderedContentStyle}>{content}</div>;
  const zoomed = (content: ReactNode) => <div style={zoomedDomStyle}>{frame(content)}</div>;
  const toolbarRow = canvasHeight !== undefined;
  const controlsVisible =
    controls === "always" || toolbarRow || isHovered || isFocusWithin || hasTouchInput;
  const handleFocus = useCallback(() => setIsFocusWithin(true), []);
  const handleBlur = useCallback(() => setIsFocusWithin(false), []);
  const handleMouseEnter = useCallback(() => setIsHovered(true), []);
  const handleMouseLeave = useCallback(() => setIsHovered(false), []);

  return (
    <View style={[styles.root, style]} testID={testID}>
      <div
        aria-label={accessibilityLabel}
        data-testid={testID ? `${testID}-canvas` : undefined}
        onClick={handleCanvasClick}
        onDoubleClick={handleDoubleClick}
        onDragStart={preventDragStart}
        onFocusCapture={handleFocus}
        onBlurCapture={handleBlur}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onPointerCancel={endPointer}
        onPointerDown={beginPointer}
        onPointerMove={movePointer}
        onPointerUp={endPointer}
        ref={canvasRef}
        role={accessibilityLabel ? "img" : undefined}
        style={renderedCanvasStyle}
      >
        {typeof children === "function" ? children(zoomed) : frame(children)}
      </div>
      {controls !== "none" ? (
        <div
          onBlurCapture={handleBlur}
          onFocusCapture={handleFocus}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          style={toolbarRow ? toolbarRowDomStyle : toolbarDomStyle}
        >
          <ViewportToolbar
            actions={actions}
            maxScale={maxScale}
            minScale={minScale}
            onReset={reset}
            onZoomIn={zoomIn}
            onZoomOut={zoomOut}
            scale={transform.scale}
            visible={controlsVisible}
            row={toolbarRow}
          />
        </div>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  root: { flex: 1, minHeight: 0, overflow: "hidden", position: "relative" },
}));

const canvasDomStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  overflow: "hidden",
  touchAction: "none",
  userSelect: "none",
};
const zoomedDomStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: "100%",
  height: "100%",
};
const contentDomStyle: React.CSSProperties = {
  flexShrink: 0,
  transformOrigin: "center center",
};
const toolbarDomStyle: React.CSSProperties = {
  position: "absolute",
  top: 0,
  right: 0,
  width: 200,
  height: 48,
  zIndex: 1,
};
const toolbarRowDomStyle: React.CSSProperties = { order: -1 };
