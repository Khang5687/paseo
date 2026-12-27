import { useCallback, useContext, useId } from "react";
import type { GestureResponderEvent } from "react-native";
import { ComposerPillRowContext } from "./pill-styles";

/** How long after a tap the next one may still belong to it. */
export const PILL_TAP_MS = 600;
/** How far apart the two taps of a double tap land. */
const SAME_SPOT = 24;

/**
 * A tap on a pill can take that pill away or make it narrower, and the next pill slides under the
 * finger. The second tap of a double tap then opens a pill he did not choose. So a tap on the spot
 * of the last one counts only on the pill that got the last one, until his finger has had a rest.
 *
 * It looks at the taps and not at what moved: a count that ticks shifts the pills all day, and a
 * tap must not get lost each time it does.
 */
export class PillRowTaps {
  private pillId: string | null = null;
  private x = 0;
  private at = Number.NEGATIVE_INFINITY;

  constructor(private readonly now: () => number = Date.now) {}

  allows(pillId: string, x: number): boolean {
    const at = this.now();
    const isSecondTap = at - this.at < PILL_TAP_MS && Math.abs(x - this.x) < SAME_SPOT;
    this.at = at;
    this.x = x;
    if (isSecondTap && pillId !== this.pillId) return false;
    this.pillId = pillId;
    return true;
  }
}

/** Says whether a press on the calling pill is meant for it, in the row above the message box. */
export function usePillRowTap(): (event: GestureResponderEvent) => boolean {
  const taps = useContext(ComposerPillRowContext)?.taps;
  const pillId = useId();
  return useCallback(
    ({ nativeEvent: { pageX } }) => {
      // The keyboard and a screen reader press a pill, not a spot.
      if (!taps || !pageX) return true;
      return taps.allows(pillId, pageX);
    },
    [pillId, taps],
  );
}

/** `press`, for a pill of the row above the message box: it ignores a tap meant for another pill. */
export function usePillRowPress(press: () => void): (event: GestureResponderEvent) => void {
  const allowsPress = usePillRowTap();
  return useCallback(
    (event) => {
      if (allowsPress(event)) press();
    },
    [allowsPress, press],
  );
}
