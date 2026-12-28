import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type GestureResponderEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { sidebarMetrics } from "@/components/sidebar/sidebar-metrics";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { selectVisibleAgentIds } from "@/screens/workspace/visible-agent-ids";
import { useWorkspaceSelectionPress } from "@/sidebar-selection";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import {
  collectAllTabs,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { getStatusDotColor } from "@/utils/status-dot-color";
import { findAskingChat } from "@/workspace-status/asking-chats";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";

const NO_AGENT_IDS: string[] = [];

/** Which chat a row's asking mark is about, and the way to it. */
export interface RowAsker {
  workspaceKey: string;
  name: string;
  /** "asks you", or "has a command for you" in the command colour. */
  does: string;
  commandsOnly: boolean;
  /** Other chats there that ask too. */
  more: number;
  onPress: (event: GestureResponderEvent) => void;
  onPressIn: (event: GestureResponderEvent) => void;
}

/** "COSC2539 tutorial asks you +1", for the row's accessible name. */
export function rowAskerLabel(asker: RowAsker): string {
  const label = `${asker.name} ${asker.does}`;
  return asker.more > 0 ? `${label} +${asker.more}` : label;
}

/** The chat a row should name (`findAskingChat`), or null when the row reads as it always did. */
export function useRowAsker(input: {
  workspace: SidebarWorkspaceEntry;
  /** The workspace is the open one. */
  selected: boolean;
  /** False while the row does something else with a press: selecting, renaming, archiving. */
  enabled: boolean;
  /** The row was just dragged, so the release that ends the drag is not a tap. */
  consumeDidDrag: () => boolean;
  onPressIn: () => void;
}): RowAsker | null {
  const { workspace, selected, consumeDidDrag, onPressIn } = input;
  const { serverId, workspaceId, workspaceKey } = workspace;
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const asks = input.enabled && workspace.statusBucket === "needs_input";
  const commandsOnly = workspace.commandsOnly === true;

  const shownAgentIds = useWorkspaceLayoutStore(
    useShallow((state) => {
      const key = asks && selected ? buildWorkspaceTabPersistenceKey(workspace) : null;
      const layout = key ? state.layoutByWorkspace[key] : undefined;
      if (!key || !layout) return NO_AGENT_IDS;
      return selectVisibleAgentIds({
        layout,
        tabs: collectAllTabs(layout.root),
        routeFocused: true,
        focusedPaneOnly: isCompact,
        explorerPaneId: selectExplorerSidebarPaneId(state, key),
        explorerVisible: isCompact ? false : undefined,
      });
    }),
  );
  const chat = useSessionStore(
    useShallow((state) => {
      const session = asks ? state.sessions[serverId] : undefined;
      return session ? findAskingChat({ session, workspaceId, commandsOnly, shownAgentIds }) : null;
    }),
  );

  const agentId = chat?.agentId ?? null;
  const openChat = useCallback(() => {
    if (agentId === null || consumeDidDrag()) return;
    navigateToWorkspace({
      serverId,
      workspaceId,
      target: { kind: "agent", agentId },
      latest: true,
    });
  }, [agentId, consumeDidDrag, serverId, workspaceId]);
  // Shift+click picks the row here too, as anywhere else on it.
  const { onPress: selectOrOpen, onPressIn: selectOrPressIn } = useWorkspaceSelectionPress({
    workspaceKey,
    onNavigate: openChat,
    onPressIn,
  });
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      selectOrOpen(event);
    },
    [selectOrOpen],
  );
  // A docked row opens on mouse-down; this press is not the row's.
  const handlePressIn = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      selectOrPressIn(event);
    },
    [selectOrPressIn],
  );

  return useMemo(() => {
    if (!chat) return null;
    return {
      workspaceKey,
      name: chat.title ?? t("sidebar.workspace.asker.unnamed"),
      does: t(
        commandsOnly ? "sidebar.workspace.asker.hasCommand" : "sidebar.workspace.asker.asksYou",
      ),
      commandsOnly,
      more: chat.more,
      onPress: handlePress,
      onPressIn: handlePressIn,
    };
  }, [chat, commandsOnly, handlePress, handlePressIn, t, workspaceKey]);
}

/**
 * The start of the row's second line: the asking chat, in its mark's colour. The name gives way
 * before the words after it, so a cut line still says what the colour means.
 */
export function RowAskerText({ asker }: { asker: RowAsker }) {
  const [isHovered, setIsHovered] = useState(false);
  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => setIsHovered(false), []);
  const color = asker.commandsOnly ? styles.command : styles.asks;
  const underline = isHovered && styles.hovered;
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={rowAskerLabel(asker)}
      onPress={asker.onPress}
      onPressIn={asker.onPressIn}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      style={textTargetStyle}
      testID={`sidebar-workspace-asker-${asker.workspaceKey}`}
    >
      <Text style={[styles.text, styles.name, color, underline]} numberOfLines={1}>
        {asker.name}
      </Text>
      <Text style={[styles.text, styles.does, color, underline]} numberOfLines={1}>
        {asker.does}
      </Text>
      {asker.more > 0 ? (
        <Text style={[styles.text, color]} numberOfLines={1}>{`+${asker.more}`}</Text>
      ) : null}
    </PressHighlight>
  );
}

/**
 * The row's mark as the same way in. It reaches over the row's padding and both its lines: 44
 * points high without moving anything, and clear of the title, which still opens the row.
 */
export function RowAskerMark({ asker, children }: { asker: RowAsker; children: ReactNode }) {
  // The row's own label and the text beside it say all this one could.
  return (
    <View aria-hidden>
      <PressHighlight
        tabIndex={-1}
        onPress={asker.onPress}
        onPressIn={asker.onPressIn}
        style={markTargetStyle}
        testID={`sidebar-workspace-asker-mark-${asker.workspaceKey}`}
      >
        {children}
      </PressHighlight>
    </View>
  );
}

function textTargetStyle({ pressed }: { pressed: boolean }) {
  return [styles.textTarget, pressed && styles.pressed];
}

function markTargetStyle({ pressed }: { pressed: boolean }) {
  return [styles.markTarget, pressed && styles.pressed];
}

const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  const markBelow = metrics.metaLine + metrics.rowPadding;
  const textAbove = theme.spacing[1];
  return {
    // Padding taken back as margin grows a target and leaves the row as it is. Unlike `hitSlop`,
    // it works in a browser too.
    textTarget: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1],
      flexShrink: 0,
      maxWidth: "100%",
      paddingTop: textAbove,
      marginTop: -textAbove,
      paddingBottom: metrics.rowPadding,
      marginBottom: -metrics.rowPadding,
    },
    markTarget: {
      paddingTop: metrics.rowPadding,
      marginTop: -metrics.rowPadding,
      paddingBottom: markBelow,
      marginBottom: -markBelow,
      paddingHorizontal: theme.spacing[2],
      marginHorizontal: -theme.spacing[2],
    },
    pressed: {
      opacity: 0.82,
    },
    text: {
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
      lineHeight: metrics.metaLine,
      flexShrink: 0,
    },
    name: {
      flexShrink: 1000,
      minWidth: 48,
    },
    does: {
      flexShrink: 1,
    },
    hovered: {
      textDecorationLine: "underline",
    },
    asks: {
      color: getStatusDotColor({ theme, bucket: "needs_input" }) ?? theme.colors.foreground,
    },
    command: {
      color: getStatusDotColor({ theme, bucket: "needs_command" }) ?? theme.colors.foreground,
    },
  };
});
