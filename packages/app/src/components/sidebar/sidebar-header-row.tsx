import type { PluginBadge } from "@getpaseo/plugin/client";
import {
  sidebarMetrics,
  SIDEBAR_ITEM_HIT_SLOP,
  SIDEBAR_ONE_LINE_ROW_HEIGHT,
} from "@/components/sidebar/sidebar-metrics";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
  type Ref,
} from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  HEADER_INNER_HEIGHT,
  HEADER_INNER_HEIGHT_MOBILE,
  useIsCompactFormFactor,
} from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { DensityIcon } from "@/components/ui/density-icon";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import { PressRow } from "@/components/ui/press-row";
import { Shortcut } from "@/components/ui/shortcut";

import { densityIconBox, type DensityIconSizes } from "@/styles/density";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { SidebarBadge, sidebarBadgeAccessibilityLabel } from "@/components/sidebar/sidebar-badge";
import { PLUGIN_SIDEBAR_NAV_ICON } from "@/sidebar-nav/item-presentation";

type SidebarHeaderRowVariant = "header" | "compact" | "inline";

export type SidebarRowIcon = ComponentType<{ size: number; color: string }>;

interface SidebarHeaderRowProps {
  icon: SidebarRowIcon | null;
  label: string;
  onPress: () => void;
  isActive?: boolean;
  testID?: string;
  nativeID?: string;
  accessibilityLabel?: string;
  /**
   * "header" (default): a sidebar-height row with its own bottom separator —
   * the lone header at the top of a sidebar (settings "Back to workspace").
   * "compact": a row with no separator, for entries that
   * sit in a header group whose wrapper owns the single divider.
   * "inline": a full-width row with no inset, for a row inside a padded container such as the
   * sidebar footer.
   */
  variant?: SidebarHeaderRowVariant;
  /** Shown in the right slot while the row is hovered, when `trailing` is not set. */
  shortcutKeys?: ShortcutKey[][] | null;
  /**
   * The right slot. A sibling of the row's button, never inside it (web cannot nest buttons). A
   * press on the slot presses the row; a button inside it presses on its own.
   */
  trailing?: ReactNode;
  /** Fork: a plugin row's count or dot, after the label. */
  badge?: PluginBadge | null;
  rowRef?: Ref<View>;
}

/**
 * Fork: what a long press on a row does, set by the group the rows sit in. The phone's Plugins
 * group opens "Buttons to show" with it. Unset, a long press does nothing.
 */
export const SidebarRowLongPressContext = createContext<(() => void) | null>(null);

/**
 * Fork: set by the phone's icon row. A row inside it, built-in or plugin, draws as a round icon
 * button with its badge on its glyph's corner. Its label becomes the button's accessible name; trailing
 * content and shortcut hints have no room and are dropped.
 */
export const SidebarIconRowContext = createContext(false);

export function SidebarHeaderRow(props: SidebarHeaderRowProps) {
  const inIconRow = useContext(SidebarIconRowContext);
  if (inIconRow) return <SidebarIconButton {...props} />;
  return <SidebarFullRow {...props} />;
}

function SidebarIconButton({
  icon,
  label,
  onPress,
  isActive = false,
  testID,
  nativeID,
  accessibilityLabel,
  badge,
  rowRef,
}: SidebarHeaderRowProps) {
  const onLongPress = useContext(SidebarRowLongPressContext) ?? undefined;
  return (
    <View ref={rowRef} collapsable={false}>
      <ToolbarButton
        size="large"
        compact
        round
        selected={isActive}
        label={sidebarBadgeAccessibilityLabel(accessibilityLabel ?? label, badge)}
        onPress={onPress}
        onLongPress={onLongPress}
        testID={testID}
        nativeID={nativeID}
        aria-current={isActive && isWeb ? "page" : undefined}
      >
        <DensityIcon
          icon={icon ?? PLUGIN_SIDEBAR_NAV_ICON}
          size="md"
          color={isActive ? "foreground" : "foregroundMuted"}
        />
        <SidebarBadge badge={badge} placement="glyph" ownerTestID={testID} />
      </ToolbarButton>
    </View>
  );
}

function SidebarFullRow({
  icon,
  label,
  onPress,
  isActive = false,
  testID,
  nativeID,
  accessibilityLabel,
  variant = "header",
  shortcutKeys = null,
  trailing,
  badge,
  rowRef,
}: SidebarHeaderRowProps) {
  const onLongPress = useContext(SidebarRowLongPressContext) ?? undefined;
  const isCompact = useIsCompactFormFactor();
  const [isHovered, setIsHovered] = useState(false);
  const handlePointerEnter = useCallback(() => setIsHovered(true), []);
  const handlePointerLeave = useCallback(() => setIsHovered(false), []);
  const isHighlighted = isHovered || isActive;
  const iconSize = ROW_ICON_SIZES[variant];

  let right = trailing ?? null;
  if (right === null && shortcutKeys && isHovered) {
    right = <Shortcut chord={shortcutKeys} />;
  }

  // Its own press target, so a press on passive content in the slot presses the row and a button
  // inside it presses on its own.
  const actionSlot = useMemo(
    () =>
      right === null ? null : (
        <PressHighlight
          onPress={onPress}
          accessible={false}
          focusable={false}
          style={styles.trailing}
          highlightStyle={styles.rowPressed}
        >
          {right}
        </PressHighlight>
      ),
    [right, onPress],
  );

  return (
    <View ref={rowRef} collapsable={false} style={getContainerStyle(variant, isCompact)}>
      <PressRow
        style={[
          styles.row,
          variant === "compact" && styles.rowCompact,
          isHighlighted && styles.rowHighlighted,
        ]}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onPress={onPress}
        onLongPress={onLongPress}
        hitSlop={SIDEBAR_ITEM_HIT_SLOP}
        pressTestID={testID}
        nativeID={nativeID}
        accessible
        accessibilityRole="button"
        accessibilityLabel={sidebarBadgeAccessibilityLabel(accessibilityLabel ?? label, badge)}
        // The web marks the open place as the current page: `aria-selected` is not allowed on a
        // button. Native keeps the selected state, which screen readers announce.
        accessibilityState={isActive && !isWeb ? SELECTED_STATE : undefined}
        aria-current={isActive && isWeb ? "page" : undefined}
        pressTargetStyle={styles.pressTarget}
        highlightStyle={styles.rowPressed}
        contentStyle={[styles.button, variant === "compact" && styles.buttonCompact]}
        actions={actionSlot}
      >
        <SidebarRowLabel
          icon={icon}
          label={label}
          iconSize={iconSize}
          isHighlighted={isHighlighted}
        />
        <SidebarBadge badge={badge} placement="inline" ownerTestID={testID} />
      </PressRow>
    </View>
  );
}

/**
 * A sidebar row's icon and label, muted until the row is highlighted. A row with its own button
 * lays them out in a row with a `theme.spacing[2]` gap.
 */
export function SidebarRowLabel({
  icon,
  label,
  iconSize = "sm",
  isHighlighted,
}: {
  icon: SidebarRowIcon | null;
  label: string;
  iconSize?: DensityIconSizes;
  isHighlighted: boolean;
}) {
  return (
    <>
      {icon ? (
        <DensityIcon
          icon={icon}
          size={iconSize}
          color={isHighlighted ? "foreground" : "foregroundMuted"}
        />
      ) : (
        <View style={styles.iconSpacer(iconSize)} />
      )}
      <Text style={[styles.label, isHighlighted && styles.labelHighlighted]}>{label}</Text>
    </>
  );
}

const SELECTED_STATE = { selected: true } as const;

/**
 * Touch-sized, every row's icon is `md`, so it fills the avatar rail and the label starts on the
 * titles' rail. Compact header rows also keep `md` (`16pt`) on pointer so plugin labels land on the
 * same title rail (`x=40`) as workspace rows.
 */
const ROW_ICON_SIZES: Record<SidebarHeaderRowVariant, DensityIconSizes> = {
  header: "md",
  compact: "md",
  inline: { touch: "md", pointer: "sm" },
};

const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    container: {
      paddingHorizontal: theme.spacing[2],
      justifyContent: "center",
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      userSelect: "none",
    },
    containerHeightCompact: {
      height: HEADER_INNER_HEIGHT_MOBILE,
    },
    containerHeightWide: {
      height: HEADER_INNER_HEIGHT,
    },
    containerCompact: {
      paddingHorizontal: theme.spacing[2],
      justifyContent: "center",
      userSelect: "none",
    },
    containerInline: {
      width: "100%",
      justifyContent: "center",
      userSelect: "none",
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      // A sidebar list's one-line row. Shorter than the header strip, so the hover highlight clears
      // the strip's bottom separator.
      minHeight: SIDEBAR_ONE_LINE_ROW_HEIGHT,
      borderRadius: theme.borderRadius.lg,
    },
    rowHighlighted: {
      backgroundColor: theme.colors.surfaceSidebarHover,
    },
    // The workspace rows' pressed fill.
    rowPressed: {
      backgroundColor: theme.colors.surfaceSidebarSelected,
    },
    // The press target follows the row's corners, so the fill and the Android ripple do too.
    pressTarget: {
      borderRadius: theme.borderRadius.lg,
    },
    button: {
      flex: 1,
      minWidth: 0,
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
      minHeight: SIDEBAR_ONE_LINE_ROW_HEIGHT,
      paddingVertical: theme.spacing[1],
      // Match the project rows' inner padding so the icons align on one vertical
      // edge with the list below.
      paddingHorizontal: theme.spacing[2],
    },
    rowCompact: {
      minHeight: metrics.compactHeight,
    },
    buttonCompact: {
      minHeight: metrics.compactHeight,
      paddingVertical: metrics.compactPadding,
    },
    iconSpacer: (size: DensityIconSizes) => ({
      width: densityIconBox(size),
      height: densityIconBox(size),
    }),
    label: {
      flexShrink: 1,
      fontSize: theme.fontSize.base,
      fontWeight: theme.fontWeight.normal,
      color: theme.colors.foregroundMuted,
    },
    labelHighlighted: {
      color: theme.colors.foreground,
    },
    trailing: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1],
      paddingRight: theme.spacing[2],
    },
  };
});

function getContainerStyle(variant: SidebarHeaderRowVariant, isCompact: boolean) {
  switch (variant) {
    case "header":
      return [
        styles.container,
        isCompact ? styles.containerHeightCompact : styles.containerHeightWide,
      ];
    case "compact":
      return styles.containerCompact;
    case "inline":
      return styles.containerInline;
  }
}
