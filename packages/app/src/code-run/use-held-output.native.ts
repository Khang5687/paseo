import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GestureResponderEvent } from "react-native";
import type { HeldOutput } from "./use-held-output.types";
import { HOLD_MS } from "./use-text-tap";

/** Points a finger may drift and still be holding, not scrolling. */
const DRIFT = 10;

/**
 * The output to show while a command prints. Android drops a selection when its text is set again,
 * and React Native does not say when text is selected. So a finger that rests on the output holds
 * what is shown, before Android selects, and new output waits. A tap on the output lets it in, as
 * the same tap ends Android's selection.
 */
export function useHeldOutput(output: string): HeldOutput {
  const [held, setHeld] = useState<string | null>(null);
  const latest = useRef(output);
  useEffect(() => {
    latest.current = output;
  }, [output]);
  const touch = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const endTouch = useCallback(() => {
    clearTimeout(touch.current?.timer);
    touch.current = null;
  }, []);
  useEffect(() => endTouch, [endTouch]);

  const release = useCallback(() => setHeld(null), []);
  const boxProps = useMemo(
    () => ({
      onTouchStart: ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
        endTouch();
        const timer = setTimeout(() => {
          touch.current = null;
          setHeld((current) => current ?? latest.current);
        }, HOLD_MS);
        touch.current = { x: pageX, y: pageY, timer };
      },
      onTouchMove: ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
        const start = touch.current;
        if (start && Math.hypot(pageX - start.x, pageY - start.y) > DRIFT) endTouch();
      },
      onTouchEnd: () => {
        // Still here: it neither rested nor moved, so it was a tap.
        if (touch.current) setHeld(null);
        endTouch();
      },
      onTouchCancel: endTouch,
    }),
    [endTouch],
  );
  return { shown: held ?? output, behind: held !== null && held !== output, release, boxProps };
}
