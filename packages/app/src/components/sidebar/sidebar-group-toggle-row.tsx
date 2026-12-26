import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import { useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type PressableStateCallbackType } from "react-native";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import { StyleSheet } from "react-native-unistyles";
import { isWeb } from "@/constants/platform";
import { sidebarMetrics, SIDEBAR_CONTENT_END_INSET } from "@/components/sidebar/sidebar-metrics";
import { sidebarWorkspaceRowStyles } from "@/components/sidebar/sidebar-workspace-row-content";
import { DensityIcon } from "@/components/ui/density-icon";
import { bySizing } from "@/components/ui/control-geometry";
import { densityIconBox } from "@/styles/density";

const EXPANDED_STATE = { expanded: true } as const;
const COLLAPSED_STATE = { expanded: false } as const;

/**
 * The row that ends a truncated group. It is a workspace row that happens to say "Show more", so
 * it takes the workspace row's geometry — height, padding, radius, and both fills — rather than a
 * set of its own. Sitting under a column of rows, anything it does differently reads as a mistake
 * rather than as a distinction. The nesting indent is the workspace row's, imported rather than
 * re-derived.
 */
export function SidebarGroupToggleRow({
  expanded,
  onPress,
  indentLevel,
  label: labelOverride,
  testID,
  trailing,
}: {
  expanded: boolean;
  onPress: () => void;
  /** Nesting steps, for a fold row under a thread row. */
  indentLevel?: number;
  /** What the row folds, instead of "Show more" / "Show less". */
  label?: string;
  testID: string;
  /** A control at the row's end, such as a kebab. */
  trailing?: ReactNode;
}) {
  const { t } = useTranslation();
  const label =
    labelOverride ??
    t(expanded ? "sidebar.workspace.actions.showLess" : "sidebar.workspace.actions.showMore");
  const rowStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.row,
      indentLevel !== undefined && sidebarWorkspaceRowStyles.rowNested(indentLevel),
      hovered && !pressed && styles.rowHovered,
    ],
    [indentLevel],
  );

  return (
    <Pressable
      accessibilityRole={isWeb ? undefined : "button"}
      accessibilityState={expanded ? EXPANDED_STATE : COLLAPSED_STATE}
      accessibilityLabel={label}
      onPress={onPress}
      style={rowStyle}
      highlightStyle={styles.rowPressed}
      testID={testID}
    >
      {({ hovered, pressed }) => (
        <>
          <View style={styles.iconSlot}>
            <DensityIcon
              icon={expanded ? ChevronUp : ChevronDown}
              size="sm"
              color={hovered || pressed ? "foreground" : "foregroundMuted"}
            />
          </View>
          <Text style={hovered || pressed ? styles.textHovered : styles.text} numberOfLines={1}>
            {label}
          </Text>
          {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    // Kept in step with `workspaceRow` in workspaces/internal/sidebar-workspace-row.tsx.
    row: {
      minHeight: metrics.rowHeight,
      marginBottom: metrics.itemGap,
      paddingVertical: metrics.rowPadding,
      paddingLeft: theme.spacing[2],
      paddingRight: SIDEBAR_CONTENT_END_INSET,
      borderRadius: theme.borderRadius.lg,
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
      userSelect: "none",
    },
    rowHovered: {
      backgroundColor: theme.colors.surfaceSidebarHover,
    },
    rowPressed: {
      backgroundColor: theme.colors.surfaceSidebarSelected,
    },
    trailing: {
      marginLeft: "auto",
      // The kebab's touch box is taller than the title line; without this it would grow the row.
      marginVertical: bySizing({ touch: -6, pointer: 0 }),
      flexShrink: 0,
    },
    // The width of a workspace row's status slot, so the label lands on the same rail as the
    // titles above it rather than two points to their left.
    iconSlot: {
      width: densityIconBox("md"),
      height: densityIconBox("md"),
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    text: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.base,
      minWidth: 0,
      flexShrink: 1,
    },
    textHovered: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
      minWidth: 0,
      flexShrink: 1,
    },
  };
});
