import { router, usePathname } from "expo-router";
import { useCallback, useMemo, useRef, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  openSidebarNavButtonsSheet,
  SidebarNavButtonsSheet,
} from "@/components/sidebar/nav-buttons-sheet";
import {
  SidebarHeaderRow,
  SidebarIconRowContext,
  SidebarRowLongPressContext,
} from "@/components/sidebar/sidebar-header-row";
import { swallowTouchRelease } from "@/components/sidebar/swallow-touch-release";
import { bySizing } from "@/components/ui/control-geometry";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { lucideIcon } from "@/components/ui/icon";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { useAppSettings, type SidebarShortcutsStyle } from "@/hooks/use-settings";
import { useGetCurrentRouteLocation } from "@/navigation/route-location";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { selectHostFeature } from "@/runtime/host-features";
import {
  builtinSidebarNavIcon,
  builtinSidebarNavLabelKey,
  shownSidebarItems,
  useSidebarArrangement,
} from "@/sidebar-nav";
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
 * Top-level sidebar navigation (the wide sidebar's shortcuts), ordered and filtered by the user's
 * `sidebarNavItems` preference. Renders nothing — not even the group wrapper — when no items are
 * visible.
 *
 * Fork (owner Q588, Q589): `sidebarShortcutsStyle` draws them as one wrapping row of icon buttons
 * (the phone icon row's buttons, through `SidebarIconRowContext`) or as a full row each. A right
 * click, or a long press on a touch screen, opens Show as icons, Show as list and Choose shortcuts.
 */
export function SidebarNavRows({ style, onBeforeNavigate }: SidebarNavRowsProps) {
  const { t } = useTranslation();
  const visibleItems = useVisibleSidebarNavItems();
  const groupRef = useRef<View | null>(null);
  const { settings, updateSettings } = useAppSettings();
  const asIcons = settings.sidebarShortcutsStyle === "icons";
  const { finePointer } = usePointerCapabilities();
  const [menuOpen, setMenuOpen] = useState(false);

  // The finger lifts over the open menu; its release must not click the menu shut.
  const openMenuFromLongPress = useCallback(() => {
    swallowTouchRelease();
    setMenuOpen(true);
  }, []);
  const showAs = useCallback(
    (sidebarShortcutsStyle: SidebarShortcutsStyle) => {
      void updateSettings({ sidebarShortcutsStyle });
    },
    [updateSettings],
  );
  const showAsIcons = useCallback(() => showAs("icons"), [showAs]);
  const showAsList = useCallback(() => showAs("list"), [showAs]);
  const groupStyle = useMemo(() => [style, asIcons && styles.iconRow], [asIcons, style]);

  if (visibleItems.length === 0) return null;

  return (
    <ContextMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <ContextMenuTrigger
        contextOnly
        triggerRef={groupRef}
        style={groupStyle}
        onContextMenu={swallowTouchRelease}
        testID="sidebar-shortcuts"
      >
        <SidebarIconRowContext.Provider value={asIcons}>
          {/* A mouse opens the menu with a right click; a held click stays a click. */}
          <SidebarRowLongPressContext.Provider value={finePointer ? null : openMenuFromLongPress}>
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
          </SidebarRowLongPressContext.Provider>
        </SidebarIconRowContext.Provider>
      </ContextMenuTrigger>
      <ContextMenuContent align="start" width={220} testID="sidebar-shortcuts-menu">
        <ContextMenuItem
          showSelectedCheck
          selected={asIcons}
          onSelect={showAsIcons}
          testID="sidebar-shortcuts-menu-icons"
        >
          {t("sidebar.navButtons.showAsIcons")}
        </ContextMenuItem>
        <ContextMenuItem
          showSelectedCheck
          selected={!asIcons}
          onSelect={showAsList}
          testID="sidebar-shortcuts-menu-list"
        >
          {t("sidebar.navButtons.showAsList")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          showSelectedCheck
          onSelect={openSidebarNavButtonsSheet}
          testID="sidebar-shortcuts-menu-choose"
        >
          {t("sidebar.navButtons.choose")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Fork: Choose shortcuts' sheet, with the wide shortcuts' checkboxes. Mounted beside the
 * shortcuts, not inside them, so unticking the last one does not close it.
 */
export function SidebarShortcutsSheet() {
  const { arrangement, setVisible } = useSidebarArrangement("wide");
  const places = useMemo(() => [arrangement.header], [arrangement.header]);
  return <SidebarNavButtonsSheet places={places} setVisible={setVisible} />;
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
  const getRouteLocation = useGetCurrentRouteLocation();

  return useCallback(() => {
    onBeforeNavigate?.();
    const activeWorkspaceSelection = getRouteLocation().activeWorkspace;
    router.navigate(
      resolveOpenNewWorkspaceRoute(
        useSessionStore.getState(),
        activeWorkspaceSelection?.serverId ?? null,
        activeWorkspaceSelection?.workspaceId ?? null,
      ),
    );
  }, [getRouteLocation, onBeforeNavigate]);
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
      icon={lucideIcon(builtinSidebarNavIcon("notes"))}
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
      icon={lucideIcon(builtinSidebarNavIcon("spend"))}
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
      icon={lucideIcon(builtinSidebarNavIcon("agent-usage"))}
      label={t(builtinSidebarNavLabelKey("agent-usage"))}
      onPress={handlePress}
      isActive={pathname === buildAgentUsageRoute()}
      testID="sidebar-agent-usage"
      variant="compact"
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  // Round icon buttons, as on the phone's icon row. Buttons that do not fit wrap to a second
  // line. The left inset puts the first glyph on the rows' 16pt icon rail: a touch glyph sits
  // 12pt inside its 44pt button, a pointer glyph 5pt inside its 26pt one. Pointer badges hang
  // off a button's corner, so the top and right padding keep them inside the scroll view
  // around the row, which clips anything outside it.
  iconRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingTop: bySizing({ touch: 0, pointer: theme.spacing[1.5] }),
    paddingLeft: bySizing({ touch: theme.spacing[4] - 12, pointer: theme.spacing[4] - 5 }),
    paddingRight: bySizing({ touch: theme.spacing[1], pointer: theme.spacing[2] }),
  },
}));

/** A row for each built-in item the wide header holds. */
const FORK_BUILTIN_ROWS: Record<
  "notes" | "spend" | "agent-usage",
  ComponentType<SidebarNavRowProps>
> = {
  notes: SidebarNotesRow,
  spend: SidebarSpendRow,
  "agent-usage": SidebarAgentUsageRow,
};
