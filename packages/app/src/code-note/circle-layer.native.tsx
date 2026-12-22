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
import { strokeSpan, type CodeBand, type CodeNoteTarget, type CodePick } from "./model";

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

interface PencilStroke {
  pointer: "pencil";
  points: Point[];
  /** Lifted: the stroke stays on screen only while its note box is open. */
  done: boolean;
}

interface FingerStroke {
  pointer: "finger";
  /** Where the finger was held, and how far the code was scrolled; it cannot scroll during a drag. */
  from: Point;
  offset: number;
  /** The lines from there to the finger: what is drawn red, and what the note gets on lifting. */
  pick: CodePick | null;
  done: boolean;
}

type Stroke = PencilStroke | FingerStroke;

export interface CodeCircleLayerProps {
  children: ReactNode;
  /** How far from the left a finger may press and hold to start: the line numbers. */
  gutterWidth: number;
  /** How far the code is scrolled, to turn the stroke into content pixels. */
  scrollOffset: () => number;
  /** The lines under a band given in content pixels. */
  pickLines: (band: CodeBand) => CodePick | null;
  onCircle: (target: CodeNoteTarget) => void;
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
  pickLines,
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
  const pickBetween = useCallback(
    (points: readonly Point[], offset: number, pick: CodeBand["pick"]) => {
      const span = strokeSpan(points);
      if (!span) return null;
      return pickLines({ top: span.top + offset, bottom: span.bottom + offset, pick });
    },
    [pickLines],
  );
  const beginPencil = useCallback(
    (at: Point) => show({ pointer: "pencil", points: [at], done: false }),
    [show],
  );
  const beginFinger = useCallback(
    (from: Point) => {
      const offset = scrollOffset();
      const pick = pickBetween([from], offset, "touched");
      show({ pointer: "finger", from, offset, pick, done: false });
    },
    [pickBetween, scrollOffset, show],
  );
  const extend = useCallback(
    (at: Point) => {
      const current = strokeRef.current;
      if (!current || current.done) return;
      if (current.pointer === "pencil") {
        show({ ...current, points: [...current.points, at] });
        return;
      }
      show({ ...current, pick: pickBetween([current.from, at], current.offset, "touched") });
    },
    [pickBetween, show],
  );
  const finish = useCallback(() => {
    const current = strokeRef.current;
    if (!current || current.done) return;
    show({ ...current, done: true });
    const pick =
      current.pointer === "pencil"
        ? pickBetween(current.points, scrollOffset(), "inside")
        : current.pick;
    if (pick) onCircle(pick.target);
  }, [onCircle, pickBetween, scrollOffset, show]);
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
        scheduleOnRN(beginPencil, startPoint(event));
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
        scheduleOnRN(beginFinger, startPoint(event));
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
  }, [abandon, beginFinger, beginPencil, extend, finish, gutterWidth]);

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
  return (
    <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
      {stroke.pointer === "pencil" ? (
        <PencilPath points={stroke.points} />
      ) : (
        stroke.pick?.stretches.map((stretch) => (
          <Rect
            key={stretch.top}
            x={0}
            y={stretch.top - stroke.offset}
            width={width}
            height={stretch.bottom - stretch.top}
            color={BAND_FILL}
          />
        ))
      )}
    </Canvas>
  );
}

function PencilPath({ points }: { points: readonly Point[] }) {
  const path = useMemo(() => {
    const [first, ...rest] = points;
    const next = Skia.Path.Make();
    next.moveTo(first.x, first.y);
    // A Pencil tick on one line still leaves a dot.
    if (rest.length === 0) next.lineTo(first.x, first.y);
    for (const point of rest) next.lineTo(point.x, point.y);
    return next;
  }, [points]);
  return <Path path={path} color={DEFAULT_DRAW_COLOR} {...STROKE} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
});
