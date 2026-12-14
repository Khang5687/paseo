import { router, usePathname } from "expo-router";
import { useCallback, useMemo, useRef, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { selectHostFeature } from "@/runtime/host-features";
import {
  builtinSidebarNavIcon,
  builtinSidebarNavLabelKey,
  shownSidebarItems,
  useSidebarArrangement,
} from "@/sidebar-nav";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { selectWorkspace } from "@/stores/session-store-hooks/selectors";
import { useUsageStoreHost } from "@/usage-store/use-usage-store-report";
import {
  buildAgentUsageRoute,
  buildNewWorkspaceRoute,
  buildNotesRoute,
  buildSpendRoute,
} from "@/utils/host-routes";

interface SidebarNavRowProps {
  onBeforeNavigate?: () => void;
}

interface SidebarNavRowsProps extends SidebarNavRowProps {
  /** Style for the group wrapper, which the sidebar owns. */
  style?: StyleProp<ViewStyle>;
}

/** The top-level items the user keeps visible, in display order: plugin items and the fork's Notes, Spend and Agent usage. */
export function useVisibleSidebarNavItems() {
  const { arrangement } = useSidebarArrangement("wide");
  return useMemo(() => shownSidebarItems(arrangement.header), [arrangement]);
}

/**
 * Top-level sidebar navigation, ordered and filtered by the user's
 * `sidebarNavItems` preference. Renders nothing — not even the group wrapper —
 * when no items are visible.
 */
export function SidebarNavRows({ style, onBeforeNavigate }: SidebarNavRowsProps) {
  const visibleItems = useVisibleSidebarNavItems();
  const groupRef = useRef<View | null>(null);

  if (visibleItems.length === 0) return null;

  return (
    <View ref={groupRef} collapsable={false} style={style}>
      {visibleItems.map((item) => {
        if (item.kind === "plugin") {
          return (
            <PluginSidebarItem
              key={item.key}
              group={item.group}
              section="header"
              fallbackAnchorRef={groupRef}
              onBeforeNavigate={onBeforeNavigate}
            />
          );
        }
        const Row = FORK_BUILTIN_ROWS[item.id];
        return <Row key={item.key} onBeforeNavigate={onBeforeNavigate} />;
      })}
    </View>
  );
}

export function resolveOpenNewWorkspaceRoute(
  sessionState: ReturnType<typeof useSessionStore.getState>,
  serverId: string | null,
  workspaceId: string | null,
) {
  if (!serverId) {
    return buildNewWorkspaceRoute();
  }

  const activeWorkspace = selectWorkspace(sessionState, serverId, workspaceId);
  // The next workspace starts where the active one is: with no project when it has none.
  if (activeWorkspace?.projectId === null) {
    const noProject = selectHostFeature(sessionState, serverId, "projectlessWorkspaces");
    return buildNewWorkspaceRoute({ serverId, noProject });
  }
  if (!activeWorkspace?.projectId || !activeWorkspace.projectRootPath) {
    return buildNewWorkspaceRoute({ serverId });
  }
  const supportsWorkspaceMultiplicity = selectHostFeature(
    sessionState,
    serverId,
    "workspaceMultiplicity",
  );
  if (
    !supportsWorkspaceMultiplicity &&
    !canCreateWorktreeForProjectKind(activeWorkspace.projectKind)
  ) {
    return buildNewWorkspaceRoute({ serverId });
  }
  return buildNewWorkspaceRoute({
    serverId,
    sourceDirectory: activeWorkspace.projectRootPath,
    projectId: activeWorkspace.projectId,
  });
}

/**
 * Opens New workspace in the active workspace's project when its host can make another one, or
 * with no project when the active workspace has none.
 */
export function useOpenNewWorkspace(onBeforeNavigate?: () => void): () => void {
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const activeWorkspaceServerId = activeWorkspaceSelection?.serverId ?? null;
  const activeWorkspaceId = activeWorkspaceSelection?.workspaceId ?? null;

  return useCallback(() => {
    onBeforeNavigate?.();
    router.navigate(
      resolveOpenNewWorkspaceRoute(
        useSessionStore.getState(),
        activeWorkspaceServerId,
        activeWorkspaceId,
      ),
    );
  }, [activeWorkspaceId, activeWorkspaceServerId, onBeforeNavigate]);
}

// Fork: Notes, Spend and Agent usage rows.
function SidebarNotesRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildNotesRoute());
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon("notes")}
      label={t(builtinSidebarNavLabelKey("notes"))}
      onPress={handlePress}
      isActive={pathname === buildNotesRoute()}
      testID="sidebar-notes"
      variant="compact"
    />
  );
}

function SidebarSpendRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildSpendRoute());
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon("spend")}
      label={t(builtinSidebarNavLabelKey("spend"))}
      onPress={handlePress}
      isActive={pathname === buildSpendRoute()}
      testID="sidebar-spend"
      variant="compact"
    />
  );
}

/** Shows only while a connected host has the usage store (docs/usage-page.md). */
function SidebarAgentUsageRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const host = useUsageStoreHost();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildAgentUsageRoute());
  }, [onBeforeNavigate]);

  if (!host) return null;
  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon("agent-usage")}
      label={t(builtinSidebarNavLabelKey("agent-usage"))}
      onPress={handlePress}
      isActive={pathname === buildAgentUsageRoute()}
      testID="sidebar-agent-usage"
      variant="compact"
    />
  );
}

/** A row for each built-in item the wide header holds. */
const FORK_BUILTIN_ROWS: Record<
  "notes" | "spend" | "agent-usage",
  ComponentType<SidebarNavRowProps>
> = {
  notes: SidebarNotesRow,
  spend: SidebarSpendRow,
  "agent-usage": SidebarAgentUsageRow,
};
