import type { ReactElement } from "react";
import { Text, View, type DimensionValue } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { formatResetTime } from "@/usage/format";
import { BOARD } from "../board-colors";
import type { BoardGauge, GaugeTone } from "../gauges";
import { MINUTE_MS, useNow } from "../use-now";
import { boardText } from "../text-size";

// The plan limits over the wide board's list: a small window with one bar each, and the names,
// percents and reset times behind a tap.

const FILL_TONE = { normal: null, amber: "fillAmber", red: "fillRed" } as const satisfies Record<
  GaugeTone,
  string | null
>;

function LimitBar({ gauge, large = false }: { gauge: BoardGauge; large?: boolean }): ReactElement {
  const tone = FILL_TONE[gauge.tone];
  const share: DimensionValue = `${Math.round(Math.min(100, gauge.usedPct))}%`;
  return (
    <View style={[styles.track, large ? styles.trackLarge : null]}>
      <View
        style={[styles.fill, tone ? styles[tone] : null, inlineUnistylesStyle({ width: share })]}
      />
    </View>
  );
}

export function LimitsKey({
  gauges,
  open,
  onPress,
}: {
  gauges: readonly BoardGauge[];
  open: boolean;
  onPress: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <PressHighlight
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t("board.wide.limits")}
      aria-expanded={open}
      style={styles.window}
      highlightStyle={styles.windowPressed}
      testID="board-limits"
    >
      {gauges.map((gauge) => (
        <LimitBar key={gauge.key} gauge={gauge} />
      ))}
    </PressHighlight>
  );
}

function LimitRow({ gauge }: { gauge: BoardGauge }): ReactElement {
  const { t } = useTranslation();
  const reset = formatResetTime(gauge.resetsAt, useNow(MINUTE_MS));
  const percent = Math.round(gauge.usedPct);
  return (
    <View
      style={styles.row}
      testID={`board-gauge-${gauge.key}`}
      accessible
      accessibilityLabel={t("board.limitLabel", {
        account: gauge.account,
        window: gauge.label,
        percent,
        reset: reset ?? "",
      })}
    >
      <View style={styles.rowTop}>
        <Text style={styles.name} numberOfLines={2}>
          {`${gauge.account} · ${gauge.label}`}
        </Text>
        <Text style={styles.percent}>{`${percent} %`}</Text>
      </View>
      <LimitBar gauge={gauge} large />
      {reset ? <Text style={styles.reset}>{t("board.resets", { time: reset })}</Text> : null}
    </View>
  );
}

/** As wide as the list, so the street's web view, which paints over the right side, never cuts it. */
export function LimitsPanel({ gauges }: { gauges: readonly BoardGauge[] }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.panel} testID="board-limits-panel">
      <Text style={styles.title}>{t("board.wide.limits")}</Text>
      {gauges.map((gauge) => (
        <LimitRow key={gauge.key} gauge={gauge} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  window: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    marginBottom: 4,
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: 9,
    backgroundColor: BOARD.window,
    boxShadow: BOARD.windowShadow,
  },
  windowPressed: {
    backgroundColor: "#15151a",
  },
  track: {
    height: 5,
    borderRadius: 3,
    overflow: "hidden",
    backgroundColor: "#25252b",
  },
  trackLarge: {
    height: 10,
    borderRadius: 5,
  },
  fill: {
    height: "100%",
    borderRadius: 5,
    backgroundColor: "#d8d0ee",
  },
  fillAmber: {
    backgroundColor: BOARD.amber,
  },
  fillRed: {
    backgroundColor: BOARD.red,
  },
  panel: {
    gap: 16,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#3a3b45",
    backgroundColor: "#24252c",
    boxShadow: "0 20px 60px rgba(0,0,0,0.75)",
  },
  title: {
    color: BOARD.text,
    fontSize: boardText(theme, 16),
    fontWeight: "700",
  },
  row: {
    gap: 5,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 10,
  },
  name: {
    flex: 1,
    minWidth: 0,
    color: BOARD.text,
    fontSize: boardText(theme, 14.5),
  },
  percent: {
    color: "#ffffff",
    fontSize: boardText(theme, 14.5),
    fontWeight: "700",
  },
  reset: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13),
  },
}));
