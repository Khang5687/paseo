import { Canvas, Path, Rect, Skia } from "@shopify/react-native-skia";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import {
  Gesture,
  GestureDetector,
  PointerType,
  type GestureStateChangeEvent,
  type PanGestureHandlerEventPayload,
} from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import { DEFAULT_DRAW_COLOR } from "@/composer/photo-editor/model";
import { strokeSpan, type CodeBand } from "./model";

/**
 * How long a finger holds still on a line number before dragging selects lines. The diff takes a
 * touch shorter than this as a tap that opens a review comment, so the two never both fire.
 */
const FINGER_HOLD_MS = 500;
/** Without `style: "stroke"` Skia fills the loop. */
const STROKE = {
  style: "stroke",
  strokeWidth: 3,
  strokeCap: "round",
  strokeJoin: "round",
} as const;
const BAND_FILL = "rgba(239, 68, 68, 0.16)";

interface Point {
  x: number;
  y: number;
}

interface Stroke {
  pointer: "pencil" | "finger";
  points: Point[];
  /** Lifted: the stroke stays on screen only while its note box is open. */
  done: boolean;
}

export interface CodeCircleLayerProps {
  children: ReactNode;
  /** How far from the left a finger may press and hold to start: the line numbers. */
  gutterWidth: number;
  /** How far the code is scrolled, to turn the stroke into content pixels when it lifts. */
  scrollOffset: () => number;
  onCircle: (band: CodeBand) => void;
  /** Keeps the lifted stroke on screen while its note box is open. */
  holdStroke: boolean;
}

function startPoint(event: GestureStateChangeEvent<PanGestureHandlerEventPayload>): Point {
  "worklet";
  // The pan starts after the pointer moved or held; step back to where it touched down.
  return { x: event.x - event.translationX, y: event.y - event.translationY };
}

/**
 * Over a scrolling code view: the Apple Pencil circles lines, and a finger pressed and held on a
 * line number then dragged selects lines. Any other finger touch scrolls as before, and a Pencil
 * tap that does not move still reaches the code.
 */
export function CodeCircleLayer({
  children,
  gutterWidth,
  scrollOffset,
  onCircle,
  holdStroke,
}: CodeCircleLayerProps) {
  const [stroke, setStroke] = useState<Stroke | null>(null);
  const [width, setWidth] = useState(0);
  const strokeRef = useRef<Stroke | null>(null);

  const show = useCallback((next: Stroke | null) => {
    strokeRef.current = next;
    setStroke(next);
  }, []);
  const begin = useCallback(
    (pointer: Stroke["pointer"], at: Point) => show({ pointer, points: [at], done: false }),
    [show],
  );
  const extend = useCallback(
    (at: Point) => {
      const current = strokeRef.current;
      if (!current || current.done) return;
      show({ ...current, points: [...current.points, at] });
    },
    [show],
  );
  const finish = useCallback(() => {
    const current = strokeRef.current;
    if (!current || current.done) return;
    show({ ...current, done: true });
    const span = strokeSpan(current.points);
    if (!span) return;
    const offset = scrollOffset();
    onCircle({
      top: span.top + offset,
      bottom: span.bottom + offset,
      pick: current.pointer === "pencil" ? "inside" : "touched",
    });
  }, [onCircle, scrollOffset, show]);
  const abandon = useCallback(() => {
    if (strokeRef.current && !strokeRef.current.done) show(null);
  }, [show]);

  // The callbacks run on the UI thread: `manager.fail()` does nothing from JS, and a pan that never
  // fails keeps the finger that wants to scroll.
  const gesture = useMemo(() => {
    const pencil = Gesture.Pan()
      .maxPointers(1)
      .minDistance(3)
      .onTouchesDown((event, manager) => {
        if (event.pointerType !== PointerType.STYLUS) manager.fail();
      })
      .onStart((event) => {
        scheduleOnRN(begin, "pencil", startPoint(event));
      })
      .onUpdate((event) => {
        scheduleOnRN(extend, { x: event.x, y: event.y });
      })
      .onEnd((_event, success) => {
        if (success) scheduleOnRN(finish);
      })
      .onFinalize(() => {
        scheduleOnRN(abandon);
      });
    const finger = Gesture.Pan()
      .maxPointers(1)
      .activateAfterLongPress(FINGER_HOLD_MS)
      .onTouchesDown((event, manager) => {
        const touch = event.changedTouches[0];
        const onGutter = touch !== undefined && touch.x <= gutterWidth;
        if (event.pointerType === PointerType.STYLUS || !onGutter) manager.fail();
      })
      .onStart((event) => {
        scheduleOnRN(begin, "finger", startPoint(event));
      })
      .onUpdate((event) => {
        scheduleOnRN(extend, { x: event.x, y: event.y });
      })
      .onEnd((_event, success) => {
        if (success) scheduleOnRN(finish);
      })
      .onFinalize(() => {
        scheduleOnRN(abandon);
      });
    return Gesture.Race(pencil, finger);
  }, [abandon, begin, extend, finish, gutterWidth]);

  const measure = useCallback((event: LayoutChangeEvent) => {
    setWidth(event.nativeEvent.layout.width);
  }, []);
  const visible = stroke !== null && (!stroke.done || holdStroke);

  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.root} onLayout={measure}>
        {children}
        {visible ? <StrokeCanvas stroke={stroke} width={width} /> : null}
      </View>
    </GestureDetector>
  );
}

function StrokeCanvas({ stroke, width }: { stroke: Stroke; width: number }) {
  const path = useMemo(() => {
    const [first, ...rest] = stroke.points;
    const next = Skia.Path.Make();
    next.moveTo(first.x, first.y);
    // A Pencil tick on one line still leaves a dot.
    if (rest.length === 0) next.lineTo(first.x, first.y);
    for (const point of rest) next.lineTo(point.x, point.y);
    return next;
  }, [stroke.points]);
  const band = useMemo(() => strokeSpan(stroke.points), [stroke.points]);
  return (
    <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
      {stroke.pointer === "finger" && band ? (
        <Rect
          x={0}
          y={band.top}
          width={width}
          height={Math.max(band.bottom - band.top, 1)}
          color={BAND_FILL}
        />
      ) : (
        <Path path={path} color={DEFAULT_DRAW_COLOR} {...STROKE} />
      )}
    </Canvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
});
