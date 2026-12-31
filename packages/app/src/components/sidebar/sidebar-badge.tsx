import type { PluginBadge } from "@getpaseo/plugin/client";
import { Text, View, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { bySizing } from "@/components/ui/control-geometry";
import {
  type SidebarSurfaceBackdrop,
  useSidebarSurfaceBackdrops,
} from "@/components/sidebar-surface";
import { knockoutRing } from "@/styles/surface-backdrop";
import { badgeCountText } from "./badge-count";

/** The row's own label with the badge's count after it, for screen readers. */
export function sidebarBadgeAccessibilityLabel(
  label: string,
  badge: PluginBadge | null | undefined,
): string {
  if (!badge || badge.count === undefined || badge.count <= 0) return label;
  return `${label}, ${badge.count}`;
}

/**
 * A plugin's count or dot, or nothing when `badge` is null. `inline` sits at the end of a
 * full-width row; `corner` sits on the top right corner of an icon button, ringed in the sidebar
 * color so it reads against the button. `glyph` is `corner` pulled inside a round button's touch
 * frame onto its glyph's corner, for buttons whose frame is much wider than the glyph (the phone's
 * icon row): it stays next to the icon and never hangs out where a scroll view would clip it. Its
 * test ID is the owner's with `-badge` added.
 */
export function SidebarBadge({
  badge,
  placement,
  ownerTestID,
}: {
  badge: PluginBadge | null | undefined;
  placement: "inline" | "corner" | "glyph";
  ownerTestID?: string;
}) {
  const sidebar = useSidebarSurfaceBackdrops().base;
  if (!badge) return null;
  const count = badge.count !== undefined && badge.count > 0 ? badge.count : null;
  const corner = placement !== "inline";
  let shapeStyle: ViewStyle = count === null ? styles.dot : styles.pill;
  if (corner) shapeStyle = count === null ? styles.cornerDot(sidebar) : styles.cornerPill(sidebar);
  let glyphStyle = null;
  if (placement === "glyph") glyphStyle = count === null ? styles.glyphDot : styles.glyphPill;
  return (
    <View
      pointerEvents="none"
      style={[
        shapeStyle,
        badge.tone === "attention" ? styles.attention : styles.warning,
        corner ? styles.corner : styles.inline,
        glyphStyle,
      ]}
      testID={ownerTestID ? `${ownerTestID}-badge` : undefined}
    >
      {count === null ? null : <Text style={styles.count}>{badgeCountText(count)}</Text>}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  pill: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.full,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
  },
  // The 2px ring is drawn inside the box, so the corner shapes are 4px wider for the same fill.
  cornerPill: (sidebar: SidebarSurfaceBackdrop) => ({
    ...knockoutRing(theme.colors[sidebar], { size: 22, width: 2 }),
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.full,
  }),
  cornerDot: (sidebar: SidebarSurfaceBackdrop) => ({
    ...knockoutRing(theme.colors[sidebar], { size: 12, width: 2 }),
    borderRadius: theme.borderRadius.full,
  }),
  attention: {
    backgroundColor: theme.colors.statusDotDanger,
  },
  warning: {
    backgroundColor: theme.colors.statusDotWarning,
  },
  inline: {
    marginLeft: "auto",
  },
  corner: {
    position: "absolute",
    top: -5,
    right: -5,
  },
  // Touch: a 20pt glyph centred in a 44pt frame spans 12 to 32. The dot's centre lands just off
  // the glyph's top right corner; the wider count pill sits a little further out, over less of
  // it. Pointer: a 16pt glyph in a 26pt frame spans 5 to 21, too small to hold the badge, so both
  // shapes centre on the glyph's corner and hang outside the frame.
  glyphDot: {
    top: bySizing({ touch: 6, pointer: -1 }),
    right: bySizing({ touch: 6, pointer: -1 }),
  },
  glyphPill: {
    top: bySizing({ touch: 1, pointer: -6 }),
    right: bySizing({ touch: 0, pointer: -6 }),
  },
  count: {
    color: theme.colors.palette.white,
    fontSize: 10,
    fontWeight: theme.fontWeight.semibold,
    lineHeight: 12,
  },
}));
