import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Gesture } from "react-native-gesture-handler";
import { useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { supportsTouchHaptics } from "@/constants/touch-timing";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { OutlineMessage } from "./messages";
import {
  moveScrub,
  positionAtOffset,
  scrubPosition,
  type ScrubAnchor,
  type ScrubTrack,
} from "./scrub";

const MOVE_MS = 120;
/** A fast drag passes many messages a frame. Closer buzzes run together into one. */
const HAPTIC_GAP_MS = 40;

export interface ScrubPick {
  /** The messages as they were when the drag began: the list can grow under the finger. */
  messages: readonly OutlineMessage[];
  index: number;
}

/**
 * Runs through the messages under a finger. A drag up or down takes the touch; a sideways one is
 * left to the panels that open from the screen's sides. Letting go picks the message, and letting
 * go on the one the handle began at does nothing.
 */
export function useScrub(input: {
  messages: readonly OutlineMessage[];
  /** The message the reader is at. */
  current: number;
  travel: number;
  /** Which way leads from the control to the middle of the screen: 1 is right. */
  inward: 1 | -1;
  /** Lines are pressed where they are, so the drag starts at the finger and not at `current`. */
  fromFinger?: boolean;
  /** A finger is on the control, dragging or not. */
  onHold?: (held: boolean) => void;
  onStart?: () => void;
  onPick: (seq: number) => void;
}) {
  const { messages, current, travel, inward, fromFinger = false, onHold, onStart, onPick } = input;
  const reducedMotion = useReducedMotion();
  const [pick, setPick] = useState<ScrubPick | null>(null);
  const isDragging = pick !== null;
  // Read when the drag ends, which can come before the first render of a quick one.
  const pickedFromRef = useRef<readonly OutlineMessage[]>(messages);
  const isDraggingRef = useRef(false);
  const isDragPressRef = useRef(false);
  const lastHapticRef = useRef(0);

  const track = useSharedValue<ScrubTrack>({ count: messages.length, travel });
  const anchor = useSharedValue<ScrubAnchor>({ position: current, y: 0, fine: false });
  const position = useSharedValue(current);
  const picked = useSharedValue(current);
  const started = useSharedValue(current);
  const isActive = useSharedValue(false);

  useEffect(() => {
    if (!isDragging) track.value = { count: messages.length, travel };
  }, [isDragging, messages.length, track, travel]);
  // Letting go is not a reason to move: the handle waits there until the chat arrives.
  useEffect(() => {
    if (isDraggingRef.current) return;
    position.value = reducedMotion ? current : withTiming(current, { duration: MOVE_MS });
  }, [current, position, reducedMotion]);

  const buzz = () => {
    const now = Date.now();
    if (!supportsTouchHaptics || now - lastHapticRef.current < HAPTIC_GAP_MS) return;
    lastHapticRef.current = now;
    void Haptics.selectionAsync().catch(() => {});
  };
  const hold = useStableEvent((held: boolean) => onHold?.(held));
  // Removed under a finger, the control never hears that it left.
  useEffect(() => () => hold(false), [hold]);
  const begin = useStableEvent((index: number) => {
    isDraggingRef.current = true;
    isDragPressRef.current = true;
    pickedFromRef.current = messages;
    onStart?.();
    buzz();
    setPick({ messages, index });
  });
  const move = useStableEvent((index: number) => {
    buzz();
    setPick((held) => (held ? { ...held, index } : held));
  });
  const end = useStableEvent((from: number, index: number, isDropped: boolean) => {
    const target = pickedFromRef.current[index];
    isDraggingRef.current = false;
    setPick(null);
    // On web the release also clicks the button under the finger.
    setTimeout(() => {
      isDragPressRef.current = false;
    }, 0);
    if (isDropped && target && index !== from) onPick(target.seq);
    else position.value = current;
  });

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-6, 6])
        .failOffsetX([-14, 14])
        .maxPointers(1)
        .onBegin(() => {
          scheduleOnRN(hold, true);
        })
        .onStart((event) => {
          const from = fromFinger
            ? positionAtOffset(event.y - event.translationY, track.value)
            : position.value;
          anchor.value = { position: from, y: event.translationY, fine: false };
          position.value = from;
          picked.value = Math.round(from);
          started.value = fromFinger ? -1 : picked.value;
          isActive.value = true;
          scheduleOnRN(begin, picked.value);
        })
        .onUpdate((event) => {
          if (!isActive.value) return;
          const finger = { y: event.translationY, away: event.translationX * inward };
          anchor.value = moveScrub(anchor.value, track.value, finger);
          position.value = scrubPosition(anchor.value, track.value, finger.y);
          const next = Math.round(position.value);
          if (next === picked.value) return;
          picked.value = next;
          scheduleOnRN(move, next);
        })
        .onFinalize((_event, success) => {
          scheduleOnRN(hold, false);
          if (!isActive.value) return;
          isActive.value = false;
          scheduleOnRN(end, started.value, picked.value, success);
        }),
    [
      anchor,
      begin,
      end,
      fromFinger,
      hold,
      inward,
      isActive,
      move,
      picked,
      position,
      started,
      track,
    ],
  );

  /** Whether a press is only the tail of a drag. */
  const isDragPress = useCallback(() => isDragPressRef.current, []);
  return { gesture, pick, position, track, isDragPress };
}
