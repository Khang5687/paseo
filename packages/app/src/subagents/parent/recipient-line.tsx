import { memo, useMemo, type ReactElement } from "react";
import { Text, View, type GestureResponderEvent } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import type { SubagentRecipient } from "./use-recipient";

const ThemedSpinner = withUnistyles(LoadingSpinner);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const HIT_SLOP = { top: 10, bottom: 6, left: 6, right: 6 };
const NAME = "\u0000";

/**
 * The line at the top of a subagent's message box: who gets the message, and at its end the way to
 * the main agent. It stays while he types, when the hint of the empty box is gone.
 */
export const SubagentRecipientLine = memo(function SubagentRecipientLine({
  recipient,
  isMoving,
  onMove,
}: {
  recipient: SubagentRecipient;
  isMoving: boolean;
  /** Null while the message cannot move, which hides the button. */
  onMove: ((event: GestureResponderEvent) => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const { name, parent } = recipient;
  // A phone's line has room for one name. The pill right above the box has the parent's.
  const isCompact = useIsCompactFormFactor();
  const unnamedParent = t("subagents.recipient.parent");
  const parentName = parent?.name ?? unnamedParent;
  // Only the name gives way when the line is short, so the words around it are texts of their own.
  const [before, after] = useMemo(
    () => t("subagents.recipient.moveTo", { name: NAME }).split(NAME),
    [t],
  );
  return (
    // Beside the button a press falls through to the box, which takes the cursor.
    <View style={styles.line} pointerEvents="box-none" testID="subagent-recipient">
      <View style={styles.to} pointerEvents="none">
        <Text style={styles.toWords} numberOfLines={1}>
          {name ? t("subagents.recipient.to", { name }) : t("subagents.recipient.toUnnamed")}
        </Text>
      </View>
      {parent && onMove ? (
        <PressHighlight
          testID="subagent-recipient-move"
          accessibilityRole="button"
          accessibilityLabel={t("subagents.recipient.moveTo", { name: parentName })}
          disabled={isMoving}
          onPress={onMove}
          style={styles.move}
          highlightStyle={styles.moveActive}
          hitSlop={HIT_SLOP}
        >
          {isMoving ? <ThemedSpinner size={12} uniProps={mutedColorMapping} /> : null}
          {before ? <Text style={styles.moveWords}>{before.trimEnd()}</Text> : null}
          <Text style={styles.moveName} numberOfLines={1}>
            {isCompact ? unnamedParent : parentName}
          </Text>
          {after ? <Text style={styles.moveWords}>{after.trimStart()}</Text> : null}
        </PressHighlight>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  line: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    width: "100%",
    minWidth: 0,
  },
  to: {
    flexShrink: 1,
    minWidth: 0,
  },
  toWords: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  move: {
    flexShrink: 0,
    maxWidth: "50%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  moveActive: {
    backgroundColor: theme.colors.surface3,
  },
  moveWords: {
    flexShrink: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  moveName: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
}));
