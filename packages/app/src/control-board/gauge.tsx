import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useAppSettings } from "@/hooks/use-settings";
import { formatResetTime } from "@/usage/format";
import { useUsageHostReports, useUsageHosts } from "@/usage/queries";
import type { UsageReportEntry } from "@/usage/types";
import { BOARD } from "./board-colors";
import { pickBoardGauges, type BoardGauge, type GaugeTone } from "./gauges";
import { Engraved } from "./parts";
import { MINUTE_MS, useNow } from "./use-now";

// The plan-limit gauges (docs/control-board.md): twenty segments in a recessed window, tick
// marks every quarter with the amber and red zones under them, and the percent and reset time.

const SEGMENTS = 20;

/** One invisible reader per host that reports usage; it hands the host's reports up. */
function HostReports({
  serverId,
  onReports,
}: {
  serverId: string;
  onReports: (serverId: string, reports: readonly UsageReportEntry[] | null) => void;
}): null {
  const { reports } = useUsageHostReports({ serverId, shouldPoll: true });
  useEffect(() => onReports(serverId, reports), [onReports, reports, serverId]);
  useEffect(() => () => onReports(serverId, null), [onReports, serverId]);
  return null;
}

/**
 * The gauges to show and the readers that fetch them. Render `readers` anywhere on the board;
 * they draw nothing.
 */
export function useBoardGauges(max: number): { gauges: BoardGauge[]; readers: ReactElement } {
  const hosts = useUsageHosts();
  const { settings } = useAppSettings();
  const [byHost, setByHost] = useState<ReadonlyMap<string, readonly UsageReportEntry[]>>(
    () => new Map(),
  );
  const handleReports = useCallback(
    (serverId: string, reports: readonly UsageReportEntry[] | null) => {
      setByHost((current) => {
        if ((current.get(serverId) ?? null) === reports) return current;
        const next = new Map(current);
        if (reports) next.set(serverId, reports);
        else next.delete(serverId);
        return next;
      });
    },
    [],
  );
  const reporting = hosts.filter((host) => host.isConnected && host.supportsUsage);
  const gauges = useMemo(
    () =>
      pickBoardGauges({
        hosts: [...byHost.values()],
        preferences: settings.usage,
        max,
      }),
    [byHost, max, settings.usage],
  );
  const readers = (
    <>
      {reporting.map((host) => (
        <HostReports key={host.serverId} serverId={host.serverId} onReports={handleReports} />
      ))}
    </>
  );
  return { gauges, readers };
}

export function SegmentGauge({
  gauge,
  large = false,
}: {
  gauge: BoardGauge;
  large?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const now = useNow(MINUTE_MS);
  const lit = Math.round(gauge.usedPct / (100 / SEGMENTS));
  const percent = Math.round(gauge.usedPct);
  const reset = formatResetTime(gauge.resetsAt, now);
  const litStyle = litStyleFor(gauge.tone);
  const valueTone = valueStyleFor(gauge.tone);
  return (
    <View
      style={[styles.gauge, large ? null : styles.gaugeSmall]}
      testID={`board-gauge-${gauge.key}`}
      accessibilityLabel={t("board.limitLabel", {
        account: gauge.account,
        window: gauge.label,
        percent,
        reset: reset ?? "",
      })}
    >
      <View style={styles.labelRow}>
        <Engraved style={large ? styles.labelLarge : styles.label}>{gauge.label}</Engraved>
        {reset ? (
          // The strip has room for the time only; the idle view says "resets".
          <Text style={[styles.reset, large ? styles.resetLarge : null]} numberOfLines={1}>
            {large ? t("board.resets", { time: reset }) : reset}
          </Text>
        ) : null}
      </View>
      <View style={styles.meterRow}>
        <View style={[styles.window, large ? styles.windowLarge : null]}>
          <View style={styles.segments}>
            {Array.from({ length: SEGMENTS }, (_, index) => (
              <View
                // oxlint-disable-next-line react/no-array-index-key -- Segments are fixed slots.
                key={index}
                style={[
                  styles.segment,
                  large ? styles.segmentLarge : null,
                  index < lit ? litStyle : null,
                ]}
              />
            ))}
          </View>
          <View style={styles.ticks}>
            <View style={[styles.tick, styles.tick25]} />
            <View style={[styles.tick, styles.tick50]} />
            <View style={[styles.tick, styles.tick75]} />
            <View style={[styles.tick, styles.tick100]} />
            <View style={styles.zoneAmber} />
            <View style={styles.zoneRed} />
          </View>
        </View>
        <View style={[styles.valueWindow, large ? styles.valueWindowLarge : null]}>
          <Text
            style={[styles.value, large ? styles.valueLarge : null, valueTone]}
            testID={`board-gauge-value-${gauge.key}`}
          >
            {`${percent}%`}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  gauge: {
    gap: 3,
    flexShrink: 0,
  },
  // 20 segments of 3 + 2 gap, the window's padding, the gap and the value window: every small
  // gauge is as wide as its meter, so a grid of them lines up.
  gaugeSmall: {
    width: 158,
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
    paddingLeft: 2,
    overflow: "hidden",
  },
  label: {
    fontSize: 10,
  },
  labelLarge: {
    fontSize: 12.5,
  },
  reset: {
    color: BOARD.muted,
    fontSize: 10.5,
    fontFamily: theme.fontFamily.mono,
  },
  resetLarge: {
    fontSize: 13,
  },
  meterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  window: {
    paddingTop: 4,
    paddingHorizontal: 4,
    paddingBottom: 9,
    borderRadius: 6,
    backgroundColor: BOARD.window,
    trialShadow: BOARD.windowShadow,
  },
  windowLarge: {
    paddingTop: 6,
    paddingHorizontal: 6,
    paddingBottom: 12,
  },
  segments: {
    flexDirection: "row",
    gap: 2,
  },
  segment: {
    width: 3,
    height: 16,
    borderRadius: 1,
    backgroundColor: "#202026",
  },
  segmentLarge: {
    width: 6,
    height: 28,
    borderRadius: 1.5,
  },
  segmentOn: {
    backgroundColor: "#dfe1e8",
    trialShadow: "0 0 4px rgba(223,225,232,0.45)",
  },
  segmentAmber: {
    backgroundColor: "#fbbf24",
    trialShadow: "0 0 5px rgba(251,191,36,0.6)",
  },
  segmentRed: {
    backgroundColor: "#ef4444",
    trialShadow: "0 0 5px rgba(239,68,68,0.7)",
  },
  ticks: {
    position: "absolute",
    left: 4,
    right: 4,
    bottom: 3,
    height: 4,
  },
  tick: {
    position: "absolute",
    top: 0,
    width: 1,
    height: 4,
    backgroundColor: "#5b5c64",
  },
  tick25: { left: "25%" },
  tick50: { left: "50%" },
  tick75: { left: "75%" },
  tick100: { right: 0 },
  zoneAmber: {
    position: "absolute",
    bottom: 0,
    left: "80%",
    width: "15%",
    height: 2,
    backgroundColor: "#a8741a",
  },
  zoneRed: {
    position: "absolute",
    bottom: 0,
    left: "95%",
    right: 0,
    height: 2,
    backgroundColor: "#b8342a",
  },
  valueWindow: {
    minWidth: 46,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: BOARD.window,
    trialShadow: BOARD.windowShadow,
  },
  valueWindowLarge: {
    minWidth: 76,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  value: {
    textAlign: "right",
    color: BOARD.lcd,
    fontFamily: theme.fontFamily.mono,
    fontVariant: ["tabular-nums"],
    fontSize: 14,
    textShadowColor: BOARD.lcdGlow,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 7,
  },
  valueLarge: {
    fontSize: 24,
  },
  valueAmber: {
    color: "#ffe7a8",
    textShadowColor: "rgba(251,191,36,0.6)",
  },
  valueRed: {
    color: "#ffc2bd",
    textShadowColor: "rgba(239,68,68,0.7)",
  },
}));

// Read at render: Unistyles resolves themed styles there, not at module load.
function litStyleFor(tone: GaugeTone) {
  if (tone === "red") return styles.segmentRed;
  if (tone === "amber") return styles.segmentAmber;
  return styles.segmentOn;
}

function valueStyleFor(tone: GaugeTone) {
  if (tone === "red") return styles.valueRed;
  if (tone === "amber") return styles.valueAmber;
  return null;
}
