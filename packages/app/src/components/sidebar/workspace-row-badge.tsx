import { sidebarMetrics } from "@/components/sidebar/sidebar-metrics";
import type { WorkspaceRowBadgeTone } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { HOST_BADGE_ICON_SIZE } from "@/hosts/host-badge";
import type { Theme } from "@/styles/theme";

/** What a badge's icon receives through `uniProps`: its color and its size. */
export type WorkspaceRowBadgeIconProps = (theme: Theme) => { color: string; size: number };

/**
 * The plugin tones plus `waiting`, the app's own badges that draw the waiting ring. `info` and
 * `waiting` follow the Working and Waiting on subagents rows of Dot colours.
 */
export type WorkspaceRowBadgeViewTone = WorkspaceRowBadgeTone | "waiting";

function toneColor(theme: Theme, tone: WorkspaceRowBadgeViewTone): string {
  if (tone === "success") return theme.colors.statusSuccess;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "info") return theme.colors.statusDotRunning;
  if (tone === "waiting") return theme.colors.statusDotWaiting;
  return theme.colors.foregroundMuted;
}

function iconProps(tone: WorkspaceRowBadgeViewTone): WorkspaceRowBadgeIconProps {
  return (theme) => ({ color: toneColor(theme, tone), size: HOST_BADGE_ICON_SIZE });
}

const ICON_PROPS: Record<WorkspaceRowBadgeViewTone, WorkspaceRowBadgeIconProps> = {
  muted: iconProps("muted"),
  success: iconProps("success"),
  warning: iconProps("warning"),
  danger: iconProps("danger"),
  info: iconProps("info"),
  waiting: iconProps("waiting"),
};

/**
 * A count or short word with a glyph before it, in the color of the state it reports, such as a
 * plugin's inbox count or the number of agents waiting. One owner for the glyph's size, the gap
 * and the text, so every badge on a row reads as the same kind of thing.
 *
 * `icon` draws the glyph from the props it is given; pass a stable function.
 */
export function WorkspaceRowBadgeView({
  icon,
  label,
  tone,
  accessibilityLabel,
  testID,
}: {
  icon: ((uniProps: WorkspaceRowBadgeIconProps) => ReactNode) | null;
  label: string | null;
  tone: WorkspaceRowBadgeViewTone;
  accessibilityLabel?: string;
  testID?: string;
}) {
  return (
    <View style={styles.item} accessibilityLabel={accessibilityLabel} testID={testID}>
      {icon ? icon(ICON_PROPS[tone]) : null}
      {label ? (
        <Text style={[styles.text, textToneStyle(tone)]} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

// Read inside render, never into a module-scope table — see docs/unistyles.md.
function textToneStyle(tone: WorkspaceRowBadgeViewTone) {
  if (tone === "success") return styles.success;
  if (tone === "warning") return styles.warning;
  if (tone === "danger") return styles.danger;
  if (tone === "info") return styles.info;
  if (tone === "waiting") return styles.waiting;
  return styles.muted;
}

const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    item: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      minWidth: 0,
      flexShrink: 1,
    },
    text: {
      fontSize: theme.fontSize.sm,
      lineHeight: metrics.textLine,
      flexShrink: 1,
    },
    muted: { color: toneColor(theme, "muted") },
    success: { color: toneColor(theme, "success") },
    warning: { color: toneColor(theme, "warning") },
    danger: { color: toneColor(theme, "danger") },
    info: { color: toneColor(theme, "info") },
    waiting: { color: toneColor(theme, "waiting") },
  };
});
