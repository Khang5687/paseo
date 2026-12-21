import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { useIndicatorMotion } from "@/components/indicator-motion";
import type { NeedsYouChat } from "@/needs-you/model";
import {
  alertOnArrival,
  alertOnTouch,
  alertOnWaitingCount,
  alertSettlesAt,
  alertAt,
  detectNewAsks,
  isAlertFlashing,
  NO_ALERT,
  type BoardAlert,
  type SeenWaits,
  type WaitingChatStamp,
} from "./alert";
import { listBoardQuestions } from "./model";
import { playBoardSound, unlockBoardAudio } from "./feedback";

// The new-ask alert on screen (docs/control-board.md): the wash behind the panels, the edge that
// breathes once it settles, and the touch that ends both. The rules live in `alert.ts`.

const WASH_MS = 1200;
/** The wash is the asking colour at this strength over the board's black, as the mock-up's. */
const WASH_OPACITY = 0.45;
const BREATHE_MS = 3600;

function waitStamp(chat: NeedsYouChat): WaitingChatStamp {
  return {
    key: chat.key,
    waitingSince: chat.waitingSince,
    asks: [
      ...listBoardQuestions(chat).map((entry) => entry.key),
      ...chat.permissions.map((permission) => permission.key),
      ...chat.waitingCommands.map((label) => `command:${label}`),
    ],
  };
}

export function useBoardAlert(
  waiting: readonly NeedsYouChat[],
  settleMs: number,
): { alert: BoardAlert; flashing: boolean; onTouch: () => void } {
  const [alert, setAlert] = useState<BoardAlert>(NO_ALERT);
  const openedAt = useRef(Date.now());
  const seen = useRef<SeenWaits>(new Map());

  useEffect(() => {
    const result = detectNewAsks(seen.current, waiting.map(waitStamp), openedAt.current);
    seen.current = result.seen;
    if (result.arrived.length > 0) {
      setAlert(alertOnArrival(Date.now()));
      playBoardSound("chime");
      return;
    }
    setAlert((current) => alertOnWaitingCount(current, waiting.length));
  }, [waiting]);

  useEffect(() => {
    const due = alertSettlesAt(alert, settleMs);
    if (due === null) return;
    const timer = setTimeout(
      () => setAlert((current) => alertAt(current, Date.now(), settleMs)),
      Math.max(0, due - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [alert, settleMs]);

  const onTouch = useCallback(() => {
    unlockBoardAudio();
    setAlert((current) => (current.phase === "none" ? current : alertOnTouch()));
  }, []);

  return { alert, flashing: isAlertFlashing(alert), onTouch };
}

/** The asking colour behind the panels; it fades in over 1.2 s and out at once. */
export function WashLayer({
  on,
  strength = WASH_OPACITY,
  testID = "board-wash",
}: {
  on: boolean;
  strength?: number;
  /** Only the board-wide layer carries the id; the phone's top bar has its own unmarked one. */
  testID?: string | null;
}) {
  const opacity = useSharedValue(on ? strength : 0);
  useEffect(() => {
    opacity.value = on
      ? withTiming(strength, {
          duration: WASH_MS,
          easing: Easing.ease,
          reduceMotion: ReduceMotion.System,
        })
      : 0;
  }, [on, opacity, strength]);
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.wash, animated]}
      testID={on && testID ? testID : undefined}
    />
  );
}

/** The settled alert: a wide edge in the asking colour that breathes, steady with reduce motion. */
export function AlertEdge({ phone }: { phone: boolean }): ReactElement {
  const motion = useIndicatorMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (motion !== "moving") {
      cancelAnimation(opacity);
      opacity.value = 1;
      return;
    }
    opacity.value = 0.45;
    opacity.value = withRepeat(
      withTiming(1, { duration: BREATHE_MS, easing: Easing.inOut(Easing.ease) }),
      -1,
      true,
    );
    return () => cancelAnimation(opacity);
  }, [motion, opacity]);
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.edge, phone ? styles.edgePhone : null, animated]}
      testID="board-alert-edge"
    >
      <View style={[styles.edgeGlow, phone ? styles.edgeGlowPhone : null]} />
    </Animated.View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wash: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.colors.signature,
  },
  edge: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 20,
    borderWidth: 10,
    borderColor: theme.colors.signature,
  },
  edgePhone: {
    borderWidth: 6,
  },
  edgeGlow: {
    flex: 1,
    boxShadow: `inset 0 0 60px 22px ${theme.colors.signature}66`,
  },
  edgeGlowPhone: {
    boxShadow: `inset 0 0 36px 12px ${theme.colors.signature}66`,
  },
}));
