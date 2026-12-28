import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import { isWaitingWorkspace, listOtherWaiting } from "@/components/sidebar/jump-targets";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useWaitingWorkspaces } from "@/hooks/use-waiting-workspaces";
import { useQuestionsOnTheWay } from "@/questions/on-the-way";
import { selectOpenWorkspaceAgentIds } from "@/screens/workspace/visible-agent-ids";
import {
  navigateToWorkspace,
  useLastWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { getStatusDotColor } from "@/utils/status-dot-color";
import { asksOffScreen, goOnByTouch } from "@/waiting-focus/find";

const NO_AGENT_IDS: string[] = [];

/** Brings the pill's 37 px up to a 44 px target. */
const TOUCH_SLOP = 4;

/**
 * The touch answer to Cmd+J, on a phone and on a tablet's docked sidebar: opens the next chat
 * waiting on you, in the open workspace and then in any other. It shows only while one that is not
 * on screen is waiting.
 */
export function NextWaitingButton({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const waiting = useWaitingWorkspaces();
  const openWorkspace = useLastWorkspaceSelection();
  const focusedPaneOnly = useIsCompactFormFactor();
  const shownAgentIds = useWorkspaceLayoutStore(
    useShallow((state) =>
      openWorkspace
        ? selectOpenWorkspaceAgentIds(state, openWorkspace, { focusedPaneOnly })
        : NO_AGENT_IDS,
    ),
  );
  // Not in the session: an answer that waits for its host takes its question out of the count.
  useQuestionsOnTheWay();
  const openAsks = openWorkspace !== null && isWaitingWorkspace(waiting, openWorkspace);
  const moreHere = useSessionStore(() => openAsks && asksOffScreen(openWorkspace, shownAgentIds));
  const others = useMemo(
    () => listOtherWaiting(waiting, openWorkspace, moreHere),
    [moreHere, openWorkspace, waiting],
  );
  const handlePress = useCallback(() => {
    const next = goOnByTouch({ waiting, open: openWorkspace, shownAgentIds });
    if (!next) return;
    navigateToWorkspace(next);
    onNavigate();
  }, [onNavigate, openWorkspace, shownAgentIds, waiting]);

  if (others.length === 0) return null;
  const label = t("sidebar.projectStrip.nextWaiting", { count: others.length });
  const commandsOnly = others.every((entry) => entry.commandsOnly);
  return (
    <View style={styles.container}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={TOUCH_SLOP}
        highlightStyle={styles.buttonPressed}
        onPress={handlePress}
        style={styles.button}
        testID="sidebar-next-waiting"
      >
        <View
          style={[styles.dot, commandsOnly && styles.commandDot]}
          testID={`sidebar-next-waiting-dot-${commandsOnly ? "needs_command" : "needs_input"}`}
        />
        <Text style={styles.label}>{label}</Text>
      </PressHighlight>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    alignItems: "center",
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  buttonPressed: {
    backgroundColor: theme.colors.surface2,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
    backgroundColor: getStatusDotColor({ theme, bucket: "needs_input" }) ?? theme.colors.accent,
  },
  commandDot: {
    backgroundColor: getStatusDotColor({ theme, bucket: "needs_command" }) ?? theme.colors.accent,
  },
  label: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
}));
