import { memo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { supportsDesktopPaneSplits } from "@/constants/layout";
import {
  SWITCH_ERROR_CONTENT,
  SwitchDestinationProvider,
  useScopedSwitchDestination,
  useSwitchDestinationReport,
  type FirstContent,
  type SwitchDestination,
} from "@/mobile-panels/switch-cover";
import type { WorkspaceCompactHeaderTabs } from "@/screens/workspace/adaptive-workspace-chrome";
import { PaneHost } from "@/screens/workspace/pane-host";
import { WorkspaceLoading } from "@/screens/workspace/workspace-route-state-views";
import type { WorkspacePaneState } from "@/screens/workspace/workspace-pane-state";
import {
  useWorkspaceLayoutStore,
  useWorkspaceLayoutStoreHydrated,
} from "@/stores/workspace-layout-store";
import { useWorkspaceRef } from "@/workspace/context";
import { SplitPanes } from "./split-panes";

export interface WorkspaceBodyProps {
  /** The screen is focused and its panes are not hidden behind a route gate. */
  isPaneFocused: boolean;
  paneFocusSuspended: boolean;
  /** A route gate covers the body, so the body reports nothing to the switch cover. */
  isGated: boolean;
  isMissingWorkspaceDirectory: boolean;
  compact: boolean;
  /** Desktop focus mode as the screen's chrome applies it. */
  focusModeEnabled: boolean;
  /** The focused pane, which a platform without splits presents alone. */
  focusedPane: WorkspacePaneState;
  hasHydratedAgents: boolean;
  hasLoadedTerminals: boolean;
  switchDestination: SwitchDestination | null;
  hideCompactHeader: boolean;
  /** Headers the split panes draw. A single pane leaves them to the column above the body. */
  renderMainHeader: () => ReactNode;
  renderCompactHeader: (paneTabs: WorkspaceCompactHeaderTabs | null) => ReactNode;
}

/**
 * Whether the body is a split layout whose panes draw the workspace header themselves. A workspace
 * without a layout yet counts too: a header that moved into the pane when its tabs arrive would
 * mount again and close the menu open in it.
 */
export function rendersSplitPanes(input: { isMissingWorkspaceDirectory: boolean }): boolean {
  return supportsDesktopPaneSplits() && !input.isMissingWorkspaceDirectory;
}

const SWITCH_EMPTY_CONTENT: FirstContent = { kind: "fallthrough", view: "empty" };

/** What the body shows in place of a panel, reported to the switch cover for it. */
function resolveBodySwitchReport(input: {
  isGated: boolean;
  isMissingWorkspaceDirectory: boolean;
  hasActiveTab: boolean;
  hasHydratedLayout: boolean;
  hasHydratedAgents: boolean;
  hasLoadedTerminals: boolean;
}): FirstContent | null {
  if (input.isGated) return null;
  if (input.isMissingWorkspaceDirectory) return SWITCH_ERROR_CONTENT;
  if (
    !input.hasActiveTab &&
    input.hasHydratedLayout &&
    input.hasHydratedAgents &&
    input.hasLoadedTerminals
  ) {
    return SWITCH_EMPTY_CONTENT;
  }
  return null;
}

/**
 * What the body shows without a tab. The saved tabs come from local storage. Without them, the
 * tabs wait on the host's agents and terminals.
 */
function NoTabsBody({
  switchDestination,
  hasHydratedLayout,
  hasHydratedTabs,
}: {
  switchDestination: SwitchDestination | null;
  hasHydratedLayout: boolean;
  hasHydratedTabs: boolean;
}) {
  if (!hasHydratedLayout || !hasHydratedTabs) {
    return (
      <SwitchDestinationProvider value={switchDestination}>
        <WorkspaceLoading waitingFor={hasHydratedLayout ? "workspace" : "cache"} />
      </SwitchDestinationProvider>
    );
  }
  return (
    <View style={styles.emptyState}>
      <Text style={styles.emptyStateText}>
        No tabs are available yet. Use New tab to create an agent or terminal.
      </Text>
    </View>
  );
}

/**
 * The workspace's panes: a split layout where the platform can draw one, otherwise the focused
 * pane alone.
 */
export const WorkspaceBody = memo(function WorkspaceBody({
  isPaneFocused,
  paneFocusSuspended,
  isGated,
  isMissingWorkspaceDirectory,
  compact,
  focusModeEnabled,
  focusedPane,
  hasHydratedAgents,
  hasLoadedTerminals,
  switchDestination,
  hideCompactHeader,
  renderMainHeader,
  renderCompactHeader,
}: WorkspaceBodyProps) {
  const { key: workspaceKey } = useWorkspaceRef();
  const layout = useWorkspaceLayoutStore((state) => state.layoutByWorkspace[workspaceKey] ?? null);
  const hasHydratedLayout = useWorkspaceLayoutStoreHydrated();
  const activeTab = focusedPane.activeTab?.descriptor ?? null;

  const contentSwitchDestination = isGated ? null : switchDestination;
  const activeTabSwitchDestination = useScopedSwitchDestination(
    contentSwitchDestination,
    activeTab ? `${activeTab.tabId}:${JSON.stringify(activeTab.target)}` : null,
  );
  useSwitchDestinationReport(
    contentSwitchDestination,
    resolveBodySwitchReport({
      isGated,
      isMissingWorkspaceDirectory,
      hasActiveTab: activeTab !== null,
      hasHydratedLayout,
      hasHydratedAgents,
      hasLoadedTerminals,
    }),
  );

  const placeholder = activeTab ? null : (
    <NoTabsBody
      switchDestination={contentSwitchDestination}
      hasHydratedLayout={hasHydratedLayout}
      hasHydratedTabs={hasHydratedAgents && hasLoadedTerminals}
    />
  );

  if (rendersSplitPanes({ isMissingWorkspaceDirectory })) {
    return (
      <SplitPanes
        key={workspaceKey}
        layout={layout}
        placeholder={layout ? null : placeholder}
        isWorkspaceFocused={isPaneFocused}
        focusModeEnabled={focusModeEnabled}
        compact={compact}
        hideCompactHeader={hideCompactHeader}
        renderMainHeader={renderMainHeader}
        renderCompactHeader={renderCompactHeader}
      />
    );
  }
  if (isMissingWorkspaceDirectory) {
    return (
      <View style={styles.emptyState}>
        <Text style={styles.emptyStateText}>
          Workspace directory is missing. Reload workspace data before opening tabs.
        </Text>
      </View>
    );
  }
  if (!activeTab) return placeholder;
  return (
    <PaneHost
      presentation="single"
      paneState={focusedPane}
      isWorkspaceFocused={isPaneFocused}
      paneFocusSuspended={paneFocusSuspended}
      switchDestination={activeTabSwitchDestination}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[6],
  },
  emptyStateText: {
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
}));
