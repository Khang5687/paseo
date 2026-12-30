import { useMemo, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import CircleAlert from "lucide-react-native/icons/circle-alert";
import CircleChevronRight from "lucide-react-native/icons/circle-chevron-right";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { knockoutRing, type SurfaceBackdrop } from "@/styles/surface-backdrop";
import { getStatusDotColor, type StatusDotBucket } from "@/utils/status-dot-color";
import { StatusRing } from "@/components/status-ring";
import { StatusWaitingRing } from "@/components/status-ring/waiting";
import { getStatusRingOffset } from "@/components/status-ring/geometry";
import {
  STATUS_INDICATOR_ALERT_SIZE,
  STATUS_INDICATOR_DOT_SIZE,
} from "@/utils/status-indicator-geometry";
import type { Theme } from "@/styles/theme";

interface StatusIconProps {
  children: ReactNode;
  statusBucket: StatusDotBucket | null;
  size?: number;
  backdrop: SurfaceBackdrop;
}
const DEFAULT_STATUS_DOT_OFFSET = -2;
const STATUS_ALERT_OFFSET = -3;
const ThemedCircleAlert = withUnistyles(CircleAlert);
const ThemedCircleChevronRight = withUnistyles(CircleChevronRight);
const needsInputAlertMapping = (theme: Theme) => ({
  color: theme.colors.surface0,
  fill: getStatusDotColor({ theme, bucket: "needs_input" }) ?? undefined,
});
const needsCommandMapping = (theme: Theme) => ({
  color: theme.colors.surface0,
  fill: getStatusDotColor({ theme, bucket: "needs_command" }) ?? undefined,
});

export function StatusIcon({
  children,
  statusBucket,
  size = 14,
  backdrop,
}: StatusIconProps): ReactElement {
  const bucket = statusBucket;
  const isRunning = bucket === "running";
  const isWaiting = bucket === "waiting";
  let statusDotColor: string | undefined;
  if (bucket === "failed") statusDotColor = styles.statusDotFailed.color;
  else if (bucket === "attention") statusDotColor = styles.statusDotAttention.color;
  const agentIconWrapperStyle = useMemo(
    () => [styles.agentIconWrapper, { width: size, height: size }],
    [size],
  );
  const statusDotStyle = useMemo(
    () => [styles.statusDot, styles[backdrop], { backgroundColor: statusDotColor }],
    [statusDotColor, backdrop],
  );

  return (
    <View style={agentIconWrapperStyle}>
      {children}
      {isRunning ? (
        <View
          style={styles.statusRing}
          accessibilityRole="progressbar"
          accessibilityLabel="Agent running"
        >
          <StatusRing backdrop={backdrop} />
        </View>
      ) : null}
      {isWaiting ? (
        <View style={styles.statusRing} accessibilityLabel="Agent waiting">
          <StatusWaitingRing backdrop={backdrop} />
        </View>
      ) : null}
      {statusDotColor ? <View style={statusDotStyle} /> : null}
      {bucket === "needs_input" ? (
        <View style={styles.statusAlertOverlay} testID="status-icon-needs_input">
          <ThemedCircleAlert size={STATUS_INDICATOR_ALERT_SIZE} uniProps={needsInputAlertMapping} />
        </View>
      ) : null}
      {bucket === "needs_command" ? (
        <View style={styles.statusAlertOverlay} testID="status-icon-needs_command">
          <ThemedCircleChevronRight
            size={STATUS_INDICATOR_ALERT_SIZE}
            uniProps={needsCommandMapping}
          />
        </View>
      ) : null}
    </View>
  );
}

const dotRing = (surface: string) =>
  knockoutRing(surface, { size: STATUS_INDICATOR_DOT_SIZE, width: 1 });

const styles = StyleSheet.create((theme) => ({
  agentIconWrapper: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  statusDot: {
    position: "absolute",
    right: DEFAULT_STATUS_DOT_OFFSET,
    bottom: DEFAULT_STATUS_DOT_OFFSET,
    borderRadius: theme.borderRadius.full,
  },
  statusRing: {
    position: "absolute",
    right: getStatusRingOffset(DEFAULT_STATUS_DOT_OFFSET, STATUS_INDICATOR_DOT_SIZE),
    bottom: getStatusRingOffset(DEFAULT_STATUS_DOT_OFFSET, STATUS_INDICATOR_DOT_SIZE),
  },
  canvas: dotRing(theme.colors.canvas),
  canvasSidebar: dotRing(theme.colors.canvasSidebar),
  surface0: dotRing(theme.colors.surface0),
  surface1: dotRing(theme.colors.surface1),
  surface2: dotRing(theme.colors.surface2),
  surfaceHover: dotRing(theme.colors.surfaceHover),
  surfaceSelected: dotRing(theme.colors.surfaceSelected),
  surfaceSidebar: dotRing(theme.colors.surfaceSidebar),
  surfaceSidebarHover: dotRing(theme.colors.surfaceSidebarHover),
  surfaceSidebarSelected: dotRing(theme.colors.surfaceSidebarSelected),
  statusAlertOverlay: {
    position: "absolute",
    right: STATUS_ALERT_OFFSET,
    bottom: STATUS_ALERT_OFFSET,
  },
  statusDotFailed: {
    color: getStatusDotColor({ theme, bucket: "failed" }) ?? undefined,
  },
  statusDotAttention: {
    color: getStatusDotColor({ theme, bucket: "attention" }) ?? undefined,
  },
}));
