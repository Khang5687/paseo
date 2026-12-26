import type { ReactElement, ReactNode } from "react";
import { Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useIndicatorMotion } from "@/components/indicator-motion";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { BOARD } from "./board-colors";
import { ElapsedText } from "./elapsed-text";
import { formatElapsedMinutes } from "./model";
import { Pulse } from "./pulse";
import { FLASH, SLOW_FLASH } from "./pulse-cycles";
import { MINUTE_MS, useNow } from "./use-now";
import { boardText } from "./text-size";

// The board's hardware (docs/control-board.md): metal panels with a screw in each corner,
// engraved labels, lamps, lit readout windows and annunciator lenses.

export type LampTone = "ask" | "green" | "white" | "amber" | "red";

export function Lamp({
  on,
  tone = "ask",
  small = false,
}: {
  on: boolean;
  tone?: LampTone;
  small?: boolean;
}): ReactElement {
  return (
    <View
      style={[
        styles.lamp,
        small ? styles.lampSmall : null,
        on && tone === "ask" ? styles.lampAsk : null,
        on && tone === "green" ? styles.lampGreen : null,
        on && tone === "white" ? styles.lampWhite : null,
        on && tone === "amber" ? styles.lampAmber : null,
        on && tone === "red" ? styles.lampRed : null,
      ]}
    />
  );
}

export function Panel({
  children,
  style,
  testID,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}): ReactElement {
  return (
    <View style={[styles.panel, style]} testID={testID}>
      <View style={[styles.screw, styles.screwTopLeft]} />
      <View style={[styles.screw, styles.screwTopRight]} />
      <View style={[styles.screw, styles.screwBottomLeft]} />
      <View style={[styles.screw, styles.screwBottomRight]} />
      {children}
    </View>
  );
}

export function Engraved({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
}): ReactElement {
  return (
    <Text style={[styles.engraved, style]} numberOfLines={1}>
      {children}
    </Text>
  );
}

/** A lit text in a recessed window: the clock. */
export function Readout({
  children,
  textStyle,
  style,
  testID,
}: {
  children: ReactNode;
  textStyle?: StyleProp<TextStyle>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}): ReactElement {
  return (
    <View style={[styles.window, style]}>
      <Text style={[styles.lcd, textStyle]} testID={testID}>
        {children}
      </Text>
    </View>
  );
}

/** The time since `since` in minutes, all of them turning over with the board's clock. */
export function MinutesText({
  since,
  style,
}: {
  since: number;
  style?: StyleProp<TextStyle>;
}): ReactElement {
  return <Text style={style}>{formatElapsedMinutes(useNow(MINUTE_MS) - since)}</Text>;
}

/**
 * The time since `since` in a recessed window: how long a chat waits or works. Only one timer on
 * screen counts `seconds`, that of the chat in the big area.
 */
export function ElapsedReadout({
  since,
  seconds = false,
  tone = "ask",
  textStyle,
}: {
  since: number;
  seconds?: boolean;
  tone?: "ask" | "green";
  textStyle?: StyleProp<TextStyle>;
}): ReactElement {
  const Timer = seconds ? ElapsedText : MinutesText;
  return (
    <View style={styles.window}>
      <Timer
        since={since}
        style={[styles.lcd, tone === "green" ? styles.lcdGreen : null, textStyle]}
      />
    </View>
  );
}

type AnnunciatorTone = "ask" | "green" | "amber";

const LIT_TEXT = {
  ask: "litAskText",
  green: "litGreenText",
  amber: "litAmberText",
} as const;

const HALO = {
  ask: "annunciatorAskHalo",
  green: "annunciatorGreenHalo",
  amber: "annunciatorAmberHalo",
} as const;

const LENS = {
  ask: "lensAsk",
  green: "lensGreen",
  amber: "lensAmber",
} as const;

/** A count behind a lens: dark at zero, lit in its colour otherwise; it can flash. */
export function Annunciator({
  count,
  label,
  tone,
  flashing = false,
  onPress,
  testID,
}: {
  count: number;
  label: string;
  tone: AnnunciatorTone;
  /** Flashes the lit lens, as the Need you lamp does from a new ask until the board is touched. */
  flashing?: boolean;
  /** Makes the lamp a key that opens its list. */
  onPress?: () => void;
  testID?: string;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const lit = count > 0;
  const resting = useIndicatorMotion() === "resting";
  const flash = resting ? SLOW_FLASH : FLASH;
  const litText = lit ? styles[LIT_TEXT[tone]] : null;
  const caseStyle = [
    styles.annunciator,
    isCompact ? styles.annunciatorCompact : null,
    lit ? styles[HALO[tone]] : null,
  ];
  const lens = (
    <Pulse cycle={flashing && lit ? flash : null} style={FILL}>
      <View style={[styles.lens, lit ? styles[LENS[tone]] : null]}>
        <Text
          style={[
            styles.annunciatorCount,
            isCompact ? styles.annunciatorCountCompact : null,
            litText,
          ]}
        >
          {count}
        </Text>
        <View style={[styles.annunciatorFoot, isCompact ? styles.annunciatorFootCompact : null]}>
          <Text
            style={[
              styles.annunciatorLabel,
              isCompact ? styles.annunciatorLabelCompact : null,
              litText,
            ]}
            numberOfLines={1}
          >
            {label}
          </Text>
        </View>
      </View>
    </Pulse>
  );
  if (onPress) {
    return (
      <PressHighlight
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${count}`}
        style={caseStyle}
        highlightStyle={styles.annunciatorPressed}
        testID={testID}
        dataSet={flashing && lit ? FLASHING_DATASET : undefined}
      >
        {lens}
      </PressHighlight>
    );
  }
  return (
    <View
      style={caseStyle}
      testID={testID}
      accessibilityLabel={`${label}: ${count}`}
      dataSet={flashing && lit ? FLASHING_DATASET : undefined}
    >
      {lens}
    </View>
  );
}

/** The host a chat runs on, as a small chip. */
export function HostChip({ label, small = false }: { label: string; small?: boolean }) {
  return (
    <View style={[styles.chip, small ? styles.chipSmall : null]}>
      <View style={styles.chipIcon} />
      <Text style={[styles.chipText, small ? styles.chipTextSmall : null]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const FLASHING_DATASET = { flashing: "true" };
const FILL = { flex: 1 };
const SCREW = 7;
const SCREW_INSET = 5;

const styles = StyleSheet.create((theme) => ({
  lamp: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: BOARD.lampOff,
    boxShadow: `inset 0 0 0 1px ${BOARD.lampOffRim}, 0 1px 0 rgba(255,255,255,0.08)`,
  },
  lampSmall: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  lampAsk: {
    backgroundColor: theme.colors.signature,
    boxShadow: `0 0 5px 1px ${theme.colors.signature}, 0 0 12px ${theme.colors.signature}99`,
  },
  lampGreen: {
    backgroundColor: BOARD.green,
    boxShadow: `0 0 5px 1px ${BOARD.green}, 0 0 12px rgba(52,211,153,0.6)`,
  },
  lampWhite: {
    backgroundColor: "#ffffff",
    boxShadow: "0 0 5px 1px #ffffff, 0 0 12px rgba(255,255,255,0.7)",
  },
  lampAmber: {
    backgroundColor: BOARD.amber,
    boxShadow: `0 0 5px 1px ${BOARD.amber}, 0 0 12px rgba(251,191,36,0.6)`,
  },
  lampRed: {
    backgroundColor: BOARD.red,
    boxShadow: `0 0 5px 1px ${BOARD.red}, 0 0 12px rgba(248,113,113,0.6)`,
  },
  panel: {
    backgroundColor: BOARD.panelFace,
    borderWidth: 1,
    borderColor: BOARD.panelBorder,
    borderRadius: 14,
    boxShadow: BOARD.panelShadow,
  },
  screw: {
    position: "absolute",
    width: SCREW,
    height: SCREW,
    borderRadius: SCREW / 2,
    backgroundColor: BOARD.screw,
    borderWidth: 1,
    borderColor: BOARD.screwRim,
    boxShadow: "inset 0 0 0 1px #8a8b93",
  },
  screwTopLeft: { top: SCREW_INSET, left: SCREW_INSET },
  screwTopRight: { top: SCREW_INSET, right: SCREW_INSET },
  screwBottomLeft: { bottom: SCREW_INSET, left: SCREW_INSET },
  screwBottomRight: { bottom: SCREW_INSET, right: SCREW_INSET },
  engraved: {
    color: BOARD.engraved,
    fontSize: boardText(theme, 11),
    fontWeight: "800",
    letterSpacing: 1.5,
    textTransform: "uppercase",
    textShadowColor: "rgba(0,0,0,0.85)",
    textShadowOffset: { width: 0, height: -1 },
    textShadowRadius: 0,
  },
  window: {
    backgroundColor: BOARD.window,
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 5,
    boxShadow: BOARD.windowShadow,
    alignSelf: "flex-start",
  },
  lcd: {
    color: BOARD.lcd,
    fontFamily: theme.fontFamily.mono,
    fontVariant: ["tabular-nums"],
    fontSize: boardText(theme, 15),
    textShadowColor: BOARD.lcdGlow,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 7,
  },
  lcdGreen: {
    color: BOARD.lcdGreen,
    textShadowColor: BOARD.lcdGreenGlow,
  },
  annunciator: {
    flex: 1,
    height: boardText(theme, 72),
    borderRadius: 9,
    padding: 4,
    backgroundColor: BOARD.annunciatorCase,
    boxShadow:
      "inset 0 0 0 1px #2c2c33, 0 1px 0 rgba(255,255,255,0.06), 0 3px 0 #040405, 0 5px 8px rgba(0,0,0,0.55)",
  },
  // A lamp takes the room its name needs, so "Done or failed" is whole on a narrow phone.
  annunciatorCompact: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "auto",
    height: boardText(theme, 58),
  },
  annunciatorAskHalo: {
    boxShadow: `inset 0 0 0 1px #2c2c33, 0 1px 0 rgba(255,255,255,0.06), 0 3px 0 #040405, 0 5px 8px rgba(0,0,0,0.55), 0 0 18px ${theme.colors.signature}4d`,
  },
  annunciatorGreenHalo: {
    boxShadow:
      "inset 0 0 0 1px #2c2c33, 0 1px 0 rgba(255,255,255,0.06), 0 3px 0 #040405, 0 5px 8px rgba(0,0,0,0.55), 0 0 18px rgba(52,211,153,0.22)",
  },
  annunciatorAmberHalo: {
    boxShadow:
      "inset 0 0 0 1px #2c2c33, 0 1px 0 rgba(255,255,255,0.06), 0 3px 0 #040405, 0 5px 8px rgba(0,0,0,0.55), 0 0 18px rgba(251,191,36,0.22)",
  },
  annunciatorPressed: {
    transform: [{ translateY: 2 }],
  },
  lens: {
    flex: 1,
    borderRadius: 5,
    overflow: "hidden",
    backgroundColor: BOARD.annunciatorLens,
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.05), inset 0 -8px 14px rgba(0,0,0,0.35)",
  },
  lensAsk: {
    backgroundColor: theme.colors.signature,
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.2), inset 0 -14px 22px rgba(20,8,60,0.55)",
  },
  lensGreen: {
    backgroundColor: BOARD.greenLens,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.2), inset 0 -14px 22px ${BOARD.greenLensEdge}`,
  },
  lensAmber: {
    backgroundColor: BOARD.amberLens,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,0.2), inset 0 -14px 22px ${BOARD.amberLensEdge}`,
  },
  annunciatorCount: {
    flex: 1,
    textAlign: "center",
    textAlignVertical: "center",
    paddingTop: 8,
    fontFamily: theme.fontFamily.mono,
    fontVariant: ["tabular-nums"],
    fontSize: boardText(theme, 28),
    fontWeight: "600",
    color: BOARD.annunciatorDark,
  },
  annunciatorCountCompact: {
    fontSize: boardText(theme, 21),
    paddingTop: 6,
  },
  annunciatorFoot: {
    height: boardText(theme, 21),
    alignItems: "center",
    justifyContent: "center",
    borderTopWidth: 1,
    borderTopColor: "rgba(0,0,0,0.3)",
  },
  annunciatorFootCompact: {
    height: boardText(theme, 18),
  },
  annunciatorLabel: {
    fontSize: boardText(theme, 10.5),
    fontWeight: "800",
    letterSpacing: 1.4,
    textTransform: "uppercase",
    color: BOARD.annunciatorLabelDark,
  },
  annunciatorLabelCompact: {
    // Larger, and the three names do not fit beside each other.
    fontSize: Math.min(boardText(theme, 9), 10),
    letterSpacing: 1,
  },
  litAskText: {
    color: "#f6f2ff",
    textShadowColor: "rgba(225,212,255,0.95)",
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 10,
  },
  litGreenText: {
    color: BOARD.greenLensText,
    textShadowColor: "rgba(160,255,214,0.85)",
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 10,
  },
  litAmberText: {
    color: BOARD.amberLensText,
    textShadowColor: "rgba(255,236,170,0.85)",
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 10,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: boardText(theme, 22),
    paddingHorizontal: 9,
    borderRadius: 11,
    backgroundColor: BOARD.chip,
    boxShadow: `inset 0 0 0 1px ${BOARD.chipRim}`,
    flexShrink: 0,
  },
  chipSmall: {
    minHeight: boardText(theme, 18),
    paddingHorizontal: 7,
  },
  chipIcon: {
    width: 8,
    height: 6,
    borderWidth: 1.5,
    borderColor: "#9a9aa4",
    borderRadius: 2,
    marginRight: 6,
  },
  chipText: {
    color: BOARD.chipText,
    fontSize: boardText(theme, 12),
    fontWeight: "600",
  },
  chipTextSmall: {
    fontSize: boardText(theme, 10.5),
  },
}));
