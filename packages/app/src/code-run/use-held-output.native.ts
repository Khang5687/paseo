import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GestureResponderEvent } from "react-native";
import type { HeldOutput } from "./use-held-output.types";
import { HOLD_MS } from "./use-text-tap";

/** Points a finger may drift and still be holding, not scrolling. */
const DRIFT = 10;

/**
 * The output to show while a command prints. Android drops a selection when its text is set again,
 * and a press that should select does nothing when that happens before it selects. React Native does
 * not say when text is selected. So new output waits from the moment a finger lands on the output,
 * and keeps waiting once the finger rests there. A tap on the output lets it in, as the same tap
 * ends Android's selection.
 */
export function useHeldOutput(output: string): HeldOutput {
  /** `kept`: the finger rested, so the hold outlasts it. */
  const [held, setHeld] = useState<{ text: string; kept: boolean } | null>(null);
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
  // The finger scrolls: what it held goes, a selection from before stays.
  const letGo = useCallback(() => {
    endTouch();
    setHeld((current) => (current?.kept ? current : null));
  }, [endTouch]);

  const release = useCallback(() => setHeld(null), []);
  const boxProps = useMemo(
    () => ({
      onTouchStart: ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
        endTouch();
        setHeld((current) => current ?? { text: latest.current, kept: false });
        const timer = setTimeout(() => {
          touch.current = null;
          setHeld((current) => current && { ...current, kept: true });
        }, HOLD_MS);
        touch.current = { x: pageX, y: pageY, timer };
      },
      onTouchMove: ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
        const start = touch.current;
        if (start && Math.hypot(pageX - start.x, pageY - start.y) > DRIFT) letGo();
      },
      onTouchEnd: () => {
        // Still here: it neither rested nor moved, so it was a tap.
        if (touch.current) setHeld(null);
        endTouch();
      },
      onTouchCancel: letGo,
    }),
    [endTouch, letGo],
  );
  const behind = held !== null && held.kept && held.text !== output;
  return { shown: held?.text ?? output, behind, release, boxProps };
}
