import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { HostBadge } from "@/hosts/host-badge";
import { useHostBadges } from "@/hosts/use-host-badges";
import { HiddenFromAgentsMark } from "@/hidden-chats/hidden-chat-ui";
import { useIsChatHiddenFromAgents } from "@/hidden-chats/use-hidden-chat";
import { useCenterChromeLayout } from "@/shell-layout/provider";

/** Under this content width (an upright iPad beside its sidebar) a wide header has no room for both. */
const PROJECT_MIN_CONTENT_WIDTH = 540;

/**
 * Which project the workspace belongs to, and which machine it runs on. A workspace with no project
 * shows only the machine.
 *
 * Compact gets both, on their own line under the workspace name: this header is the only thing on
 * screen that says where the workspace lives, because the sidebar that normally carries the host
 * badge is closed. It still follows the host's own badge setting, so a purely local setup stays
 * quiet. A project name that only repeats the workspace name is dropped on wide, where the two sit
 * side by side, and kept on compact, where the line exists for the host anyway. A narrow wide header
 * drops it too, for the workspace name: the sidebar beside it already shows the project.
 *
 * The open chat, when hidden from agents, ends the line with the crossed-out eye: worded on wide,
 * the eye alone on compact, where the line is short.
 */
export function WorkspaceHeaderProjectRow({
  subtitle,
  isSubtitleDistinct,
  serverId,
  activeAgentId = null,
}: {
  subtitle: string | null;
  isSubtitleDistinct: boolean;
  serverId: string;
  /** The chat in the active tab, if any. */
  activeAgentId?: string | null;
}) {
  const isCompact = useIsCompactFormFactor();
  const hostBadge = useHostBadges({ enabled: isCompact }).get(serverId) ?? null;
  const hidden = useIsChatHiddenFromAgents(serverId, activeAgentId);
  const hasRoom = useCenterChromeLayout().width >= PROJECT_MIN_CONTENT_WIDTH;
  const showProject = subtitle !== null && (isCompact || (isSubtitleDistinct && hasRoom));
  if (!showProject && !hostBadge && !hidden) {
    return null;
  }
  return (
    <View style={styles.row}>
      {showProject ? (
        <Text
          testID="workspace-header-subtitle"
          style={[styles.project, isCompact ? styles.projectCompact : styles.projectWide]}
          numberOfLines={1}
        >
          {subtitle}
        </Text>
      ) : null}
      {showProject && hostBadge ? <Text style={styles.separator}>·</Text> : null}
      {hostBadge ? <HostBadge badge={hostBadge} /> : null}
      {hidden ? (
        <HiddenFromAgentsMark
          serverId={serverId}
          agentId={activeAgentId}
          variant={isCompact ? "icon" : "badge"}
          testID="workspace-header-hidden-from-agents"
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The compact header stretches this row to its available title width. Within that width,
  // the project truncates and HostBadge yields its label while retaining its fixed icon.
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minWidth: 0,
    flexShrink: 1,
  },
  project: {
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
    minWidth: 0,
  },
  projectCompact: {
    fontSize: theme.fontSize.sm,
  },
  projectWide: {
    fontSize: theme.fontSize.base,
  },
  separator: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
}));
