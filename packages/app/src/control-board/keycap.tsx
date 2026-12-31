import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  // oxlint-disable-next-line paseo/no-raw-pressable -- Keycaps draw their own press: the cap sinks onto its wall.
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import * as Haptics from "expo-haptics";
import Svg, { Circle, Defs, Line, Pattern, Rect } from "react-native-svg";
import { useIsCompactFormFactor } from "@/constants/layout";
import { supportsTouchHaptics } from "@/constants/touch-timing";
import { BOARD } from "./board-colors";
import { boardKeyPress } from "./feedback";
import { Lamp } from "./parts";
import { boardText } from "./text-size";

// Keycaps (docs/control-board.md): a raised cap with a printed legend and a lamp. The cap sits on
// a dark wall drawn with a hard shadow, and sinks 3 px while pressed. Tap is the only gesture,
// except on SEND, which a hold sends the other way, and the guarded key, which needs a 1 s hold.

/** `quiet`: a live key beside more important ones. Only `disabled` makes a key look dead. */
type KeyTone = "plain" | "lit" | "quiet" | "ok";

/** `words`: legends as they are written, larger, for the wide board; else small engraved capitals. */
export const KeyLegendContext = createContext<"capitals" | "words">("capitals");

const tick = boardKeyPress;

const LEGEND_INK = {
  plain: "legendPlain",
  lit: "legendLit",
  quiet: "legendQuiet",
  ok: "legendOk",
  dead: "legendDead",
} as const satisfies Record<KeyTone | "dead", string>;

export function Key({
  label,
  onPress,
  onLongPress,
  tone = "plain",
  small = false,
  lamp,
  icon,
  arrow = false,
  disabled = false,
  style,
  testID,
  accessibilityLabel,
  accessibilityHint,
}: {
  label: string;
  onPress: (event: GestureResponderEvent) => void;
  onLongPress?: (event: GestureResponderEvent) => void;
  tone?: KeyTone;
  small?: boolean;
  /** A lamp inside the cap: "off", "on", or none. A lit key's lamp is always on. */
  lamp?: "off" | "on";
  /** Shows in place of the label, which screen readers still get. */
  icon?: ReactNode;
  /** After the legend of a key that goes to another chat. */
  arrow?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const words = useContext(KeyLegendContext) === "words";
  const shown = disabled ? "dead" : tone;
  const lit = shown === "lit";
  const accessibilityState = useMemo(() => ({ disabled }), [disabled]);
  const pressedStyle = lit ? styles.keyLitPressed : styles.keyPressed;
  const keyStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [
      styles.key,
      isCompact ? styles.keyCompact : null,
      small ? styles.keySmall : null,
      icon ? styles.keyIcon : null,
      lit ? styles.keyLit : null,
      shown === "dead" || shown === "quiet" ? styles.keyDark : null,
      shown === "ok" ? styles.keyOk : null,
      pressed && !disabled ? pressedStyle : null,
      style,
    ],
    [disabled, icon, isCompact, lit, pressedStyle, shown, small, style],
  );
  return (
    <Pressable
      onPressIn={disabled ? undefined : tick}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState}
      testID={testID}
      style={keyStyle}
    >
      {lamp || lit ? <Lamp on={lit || lamp === "on"} tone={lit ? "white" : "ask"} /> : null}
      {icon ?? (
        <Text
          style={[
            styles.legend,
            isCompact ? styles.legendCompact : null,
            small ? styles.legendSmall : null,
            words ? styles.legendWords : null,
            styles[LEGEND_INK[shown]],
          ]}
          numberOfLines={1}
        >
          {label}
        </Text>
      )}
      {arrow ? <Text style={[styles.arrow, styles[LEGEND_INK[shown]]]}>›</Text> : null}
    </Pressable>
  );
}

const HOLD_MS = 1000;
const RING_SIZE = 24;
const RING_RADIUS = 9.5;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/**
 * A guarded key in a hatched collar: hold it for a full second while the ring fills; letting go
 * early does nothing. For actions that touch many chats at once.
 */
export function HoldKey({
  label,
  hint,
  onConfirm,
  disabled = false,
  testID,
}: {
  label: string;
  hint: string;
  onConfirm: () => void;
  disabled?: boolean;
  testID?: string;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const words = useContext(KeyLegendContext) === "words";
  const [progress, setProgress] = useState(0);
  const frameRef = useRef<number | null>(null);
  const stop = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    setProgress(0);
  }, []);
  useEffect(() => stop, [stop]);
  const start = useCallback(() => {
    if (disabled) return;
    tick();
    const startedAt = Date.now();
    const step = () => {
      const next = Math.min(1, (Date.now() - startedAt) / HOLD_MS);
      if (next >= 1) {
        stop();
        if (supportsTouchHaptics) {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        }
        onConfirm();
        return;
      }
      setProgress(next);
      frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
  }, [disabled, onConfirm, stop]);
  const accessibilityState = useMemo(() => ({ disabled }), [disabled]);
  const keyStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [
      styles.key,
      styles.holdKey,
      isCompact ? styles.keyCompact : null,
      disabled ? styles.keyDark : null,
      pressed && !disabled ? styles.keyPressed : null,
    ],
    [disabled, isCompact],
  );

  return (
    <View style={styles.collar}>
      <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
        <Defs>
          <Pattern
            id="board-hatch"
            width={8}
            height={8}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <Rect width={8} height={8} fill={BOARD.collarDark} />
            <Line x1={0} y1={0} x2={0} y2={8} stroke={BOARD.collarLight} strokeWidth={8} />
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" rx={14} fill="url(#board-hatch)" />
      </Svg>
      <Pressable
        onPressIn={start}
        onPressOut={stop}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${hint}`}
        accessibilityState={accessibilityState}
        testID={testID}
        style={keyStyle}
      >
        <View style={styles.ring}>
          <Svg width={RING_SIZE} height={RING_SIZE}>
            <Circle
              cx={RING_SIZE / 2}
              cy={RING_SIZE / 2}
              r={RING_RADIUS}
              stroke={BOARD.window}
              strokeWidth={4}
              fill="none"
            />
            {progress > 0 ? (
              <Circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                stroke={BOARD.lcd}
                strokeWidth={4}
                fill="none"
                strokeDasharray={`${RING_LENGTH} ${RING_LENGTH}`}
                strokeDashoffset={RING_LENGTH * (1 - progress)}
                transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
              />
            ) : null}
          </Svg>
          <View style={styles.ringLamp}>
            <Lamp on={progress > 0} tone="ask" />
          </View>
        </View>
        <View style={styles.holdLegend}>
          <Text
            style={[
              styles.legend,
              isCompact ? styles.legendCompact : null,
              words ? styles.legendWords : null,
              disabled ? styles.legendDead : null,
            ]}
            numberOfLines={2}
          >
            {label}
          </Text>
          <Text style={[styles.holdHint, disabled ? styles.legendDead : null]}>{hint}</Text>
        </View>
      </Pressable>
    </View>
  );
}

const WALL = 4;

const styles = StyleSheet.create((theme) => ({
  key: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    minHeight: 56,
    paddingHorizontal: 18,
    marginBottom: WALL,
    borderRadius: 10,
    backgroundColor: BOARD.keyFace,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.17), inset 0 -1px 0 rgba(0,0,0,0.45), 0 0 0 1px #060607, 0 ${WALL}px 0 1px ${BOARD.keyWall}, 0 ${WALL + 3}px 9px rgba(0,0,0,0.65)`,
  },
  keyCompact: {
    minHeight: 48,
    paddingHorizontal: 14,
  },
  keySmall: {
    minHeight: 44,
    paddingHorizontal: 13,
  },
  keyIcon: {
    minWidth: 46,
    paddingHorizontal: 0,
  },
  keyPressed: {
    transform: [{ translateY: 3 }],
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.1), inset 0 -1px 0 rgba(0,0,0,0.45), 0 0 0 1px #060607, 0 1px 0 1px ${BOARD.keyWall}, 0 2px 3px rgba(0,0,0,0.6)`,
  },
  keyLit: {
    backgroundColor: theme.colors.signature,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.55), inset 0 -1px 0 rgba(40,20,100,0.4), 0 0 0 1px #160c33, 0 ${WALL}px 0 1px rgba(20,10,50,0.9), 0 ${WALL + 3}px 9px rgba(0,0,0,0.6), 0 0 22px ${theme.colors.signature}55`,
  },
  keyLitPressed: {
    transform: [{ translateY: 3 }],
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.45), 0 0 0 1px #160c33, 0 1px 0 1px rgba(20,10,50,0.9), 0 2px 3px rgba(0,0,0,0.6), 0 0 14px ${theme.colors.signature}4d`,
  },
  keyDark: {
    backgroundColor: BOARD.keyFaceDark,
  },
  keyOk: {
    backgroundColor: BOARD.keyFaceOk,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.17), inset 0 -1px 0 rgba(0,0,0,0.45), 0 0 0 1px #060607, 0 ${WALL}px 0 1px ${BOARD.keyWallOk}, 0 ${WALL + 3}px 9px rgba(0,0,0,0.65)`,
  },
  legend: {
    color: BOARD.keyInk,
    fontSize: boardText(theme, 14),
    fontWeight: "800",
    letterSpacing: 1.3,
    textTransform: "uppercase",
  },
  legendCompact: {
    fontSize: boardText(theme, 13),
  },
  legendSmall: {
    fontSize: boardText(theme, 12),
  },
  legendWords: {
    fontSize: boardText(theme, 15.5),
    fontWeight: "700",
    letterSpacing: 0,
    textTransform: "none",
  },
  arrow: {
    fontSize: boardText(theme, 22),
    lineHeight: boardText(theme, 22),
    fontWeight: "500",
    marginTop: -3,
  },
  legendPlain: {
    color: BOARD.keyInk,
  },
  legendLit: {
    color: theme.colors.signatureInk,
  },
  legendQuiet: {
    color: BOARD.keyInkQuiet,
  },
  legendDead: {
    color: BOARD.keyInkDead,
  },
  legendOk: {
    color: BOARD.keyInkOk,
  },
  collar: {
    maxWidth: "100%",
    flexDirection: "row",
    paddingTop: 5,
    paddingHorizontal: 5,
    paddingBottom: 2,
    borderRadius: 14,
    overflow: "hidden",
    boxShadow: "inset 0 0 0 1px #070708, 0 1px 0 rgba(255,255,255,0.06)",
  },
  holdKey: {
    flexShrink: 1,
    paddingLeft: 12,
  },
  ring: {
    width: RING_SIZE,
    height: RING_SIZE,
  },
  ringLamp: {
    position: "absolute",
    left: 7,
    top: 7,
  },
  holdLegend: {
    flexShrink: 1,
    gap: 3,
    alignItems: "flex-start",
  },
  holdHint: {
    color: BOARD.keyInkQuiet,
    fontSize: boardText(theme, 9.5),
    fontWeight: "700",
    letterSpacing: 1.3,
  },
}));
