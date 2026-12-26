import { useCallback, useEffect, useRef, useState } from "react";
import { View, type GestureResponderEvent, type ViewProps } from "react-native";
import { MovedPressGuard as Guard, type Point, type PressedView } from "./guard";

/** A finger that goes further than this scrolls. */
const SCROLL_SLOP = 10;

/** A `View` whose content ignores a press meant for what was under the finger before. */
export function MovedPressGuard(props: ViewProps) {
  const [guard] = useState(() => new Guard());
  useEffect(() => () => guard.forget(), [guard]);
  const downAt = useRef<Point>({ x: 0, y: 0 });
  const handleStart = useCallback(
    (event: GestureResponderEvent) => {
      const { pageX: x, pageY: y } = event.nativeEvent;
      downAt.current = { x, y };
      // As the responder this view takes the press, and does nothing with it. A list still scrolls.
      return guard.pressed(event.target as unknown as PressedView, { x, y });
    },
    [guard],
  );
  const handleMove = useCallback(
    ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
      const { x, y } = downAt.current;
      if (Math.hypot(pageX - x, pageY - y) > SCROLL_SLOP) guard.forget();
    },
    [guard],
  );
  // Android takes the finger over for a scroll with a cancel; on iOS the moves go on.
  const handleCancel = useCallback(() => guard.forget(), [guard]);
  return (
    <View
      {...props}
      onStartShouldSetResponderCapture={handleStart}
      onTouchMove={handleMove}
      onTouchCancel={handleCancel}
    />
  );
}
