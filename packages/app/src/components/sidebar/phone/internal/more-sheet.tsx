import { router } from "expo-router";
import Archive from "lucide-react-native/icons/archive";
import Blocks from "lucide-react-native/icons/blocks";
import CircleHelp from "lucide-react-native/icons/circle-question-mark";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import FolderPlus from "lucide-react-native/icons/folder-plus";
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal";
import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type Insets, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SidebarHelpMenuItems } from "@/components/sidebar/sidebar-help-menu";
import { DensityIcon } from "@/components/ui/density-icon";
import {
  iconButtonChromeHitSlop,
  type IconButtonChromeState,
} from "@/components/ui/icon-button-chrome";
import { foregroundIconColorMapping } from "@/components/ui/icon-color";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  type MenuPageDefinition,
} from "@/components/ui/dropdown-menu";
import { useOfflineFiles } from "@/offline-files/store";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import {
  builtinSidebarNavIcon,
  builtinSidebarNavLabelKey,
  shownSidebarItems,
  type SidebarArrangement,
} from "@/sidebar-nav";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useOpenSidebarUsage, useUsageInSidebar } from "@/usage";
import { useUsageStoreHost } from "@/usage-store/use-usage-store-report";
import {
  buildAgentUsageRoute,
  buildNotesRoute,
  buildPluginsRoute,
  buildSavedRoute,
  buildSchedulesRoute,
  buildSpendRoute,
} from "@/utils/host-routes";
import { openSidebarNavButtonsSheet } from "@/components/sidebar/nav-buttons-sheet";

/** What the More sheet's rows do. The sidebar owns these. */
export interface PhoneMoreActions {
  closeSidebar: () => void;
  onAddProject: () => void;
  /** The capsule's Settings button runs this; the sheet has no Settings row. */
  onSettings: () => void;
  onAddHost: () => void;
  onManageHosts: () => void;
  onOpenHostSettings: (serverId: string) => void;
}

const ThemedEllipsis = withUnistyles(Ellipsis);
const archivedLeading = <DensityIcon icon={Archive} size="sm" color="foregroundMuted" />;
const schedulesLeading = (
  <DensityIcon icon={builtinSidebarNavIcon("schedules")} size="sm" color="foregroundMuted" />
);
const pluginsLeading = <DensityIcon icon={Blocks} size="sm" color="foregroundMuted" />;
const usageLeading = (
  <DensityIcon icon={builtinSidebarNavIcon("usage")} size="sm" color="foregroundMuted" />
);
const addProjectLeading = <DensityIcon icon={FolderPlus} size="sm" color="foregroundMuted" />;
const helpLeading = <DensityIcon icon={CircleHelp} size="sm" color="foregroundMuted" />;
const buttonsLeading = <DensityIcon icon={SlidersHorizontal} size="sm" color="foregroundMuted" />;

type MoreItem = SidebarArrangement<"compact">["more"]["entries"][number]["item"];
type MoreBuiltinItem = Extract<MoreItem, { kind: "builtin" }>;
type MorePluginItem = Extract<MoreItem, { kind: "plugin" }>;
type MoreBuiltinId = MoreBuiltinItem["id"];

/** Fork: where the More sheet's built-in rows go. */
const MORE_BUILTIN_ROUTES = {
  notes: buildNotesRoute,
  spend: buildSpendRoute,
  "agent-usage": buildAgentUsageRoute,
  saved: buildSavedRoute,
} satisfies Record<MoreBuiltinId, () => string>;

function MoreBuiltinRow({
  id,
  count,
  closeSidebar,
}: {
  id: MoreBuiltinId;
  /** Saved's file count, shown at the row's end as on the desktop footer row. */
  count: number | null;
  closeSidebar: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const leading = useMemo(
    () => <DensityIcon icon={builtinSidebarNavIcon(id)} size="sm" color="foregroundMuted" />,
    [id],
  );
  const trailing = useMemo(
    () =>
      count === null ? null : (
        <Text style={styles.count} testID={`sidebar-${id}-count`}>
          {count}
        </Text>
      ),
    [count, id],
  );
  const open = useCallback(() => {
    closeSidebar();
    router.push(MORE_BUILTIN_ROUTES[id]());
  }, [closeSidebar, id]);
  return (
    <DropdownMenuItem
      testID={`sidebar-${id}`}
      leading={leading}
      trailing={trailing}
      onSelect={open}
    >
      {t(builtinSidebarNavLabelKey(id))}
    </DropdownMenuItem>
  );
}

const HELP_PAGE_ID = "help";

/**
 * The More button and the sheet it opens: plain Usage row at the top when Usage is not shown in
 * the sidebar, followed by Archived, Schedules and Plugins, the footer plugin items its place shows, then
 * Add project and Help.
 */
export function PhoneMoreSheet({
  place,
  actions,
  triggerStyle,
  triggerHitSlop = iconButtonChromeHitSlop("floating"),
  glyphSize,
}: {
  place: SidebarArrangement<"compact">["more"];
  actions: PhoneMoreActions;
  triggerStyle: (state: IconButtonChromeState) => StyleProp<ViewStyle>;
  triggerHitSlop?: Insets;
  glyphSize: number;
}): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<View | null>(null);
  const openUsage = useOpenSidebarUsage();
  const savedCount = useOfflineFiles()?.length ?? 0;
  const hasUsageStore = useUsageStoreHost() !== null;
  const { inSidebar: usageInSidebar } = useUsageInSidebar();
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const { closeSidebar, onAddProject } = actions;
  const helpLabel = t("sidebar.help.trigger");

  const openArchived = useCallback(() => {
    setCommandCenterOpen(true, { tab: "archived" });
  }, [setCommandCenterOpen]);
  const openSchedules = useCallback(() => {
    closeSidebar();
    router.push(buildSchedulesRoute());
  }, [closeSidebar]);
  const openPlugins = useCallback(() => {
    closeSidebar();
    router.push(buildPluginsRoute());
  }, [closeSidebar]);
  const beforePluginNavigate = useCallback(() => {
    setOpen(false);
    closeSidebar();
  }, [closeSidebar]);

  const pages = useMemo(
    (): MenuPageDefinition[] => [
      { id: HELP_PAGE_ID, title: helpLabel, content: <SidebarHelpMenuItems /> },
    ],
    [helpLabel],
  );

  const shown = shownSidebarItems(place);
  // Saved on this device shows once something is saved, as on the desktop footer; Agent usage
  // once a connected host has the usage store.
  const builtinItems = shown.filter(
    (item): item is MoreBuiltinItem =>
      item.kind === "builtin" &&
      (item.id !== "saved" || savedCount > 0) &&
      (item.id !== "agent-usage" || hasUsageStore),
  );
  const pluginItems = shown.filter((item): item is MorePluginItem => item.kind === "plugin");

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} compactMode="sheet">
      <DropdownMenuTrigger
        ref={triggerRef}
        style={triggerStyle}
        hitSlop={triggerHitSlop}
        accessibilityRole="button"
        accessibilityLabel={t("sidebar.actions.more")}
        testID="sidebar-more"
      >
        <ThemedEllipsis size={glyphSize} uniProps={foregroundIconColorMapping} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        sheetTitle={t("sidebar.actions.more")}
        pages={pages}
        scrollable
        testID="sidebar-more-sheet"
      >
        {usageInSidebar ? null : (
          <>
            <DropdownMenuItem
              testID="sidebar-usage-icon"
              leading={usageLeading}
              onSelect={openUsage}
            >
              {t(builtinSidebarNavLabelKey("usage"))}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          testID="sidebar-more-archived"
          leading={archivedLeading}
          onSelect={openArchived}
        >
          {t("sidebar.archived.title")}
        </DropdownMenuItem>
        <DropdownMenuItem
          testID="sidebar-schedules"
          leading={schedulesLeading}
          onSelect={openSchedules}
        >
          {t(builtinSidebarNavLabelKey("schedules"))}
        </DropdownMenuItem>
        <DropdownMenuItem testID="sidebar-plugins" leading={pluginsLeading} onSelect={openPlugins}>
          {t("sidebar.plugins.title")}
        </DropdownMenuItem>
        {builtinItems.map((item) => (
          <MoreBuiltinRow
            key={item.key}
            id={item.id}
            count={item.id === "saved" ? savedCount : null}
            closeSidebar={closeSidebar}
          />
        ))}
        {pluginItems.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            {pluginItems.map((item) => (
              <PluginSidebarItem
                key={item.key}
                group={item.group}
                section="footer"
                presentation="menu"
                fallbackAnchorRef={triggerRef}
                onBeforeNavigate={beforePluginNavigate}
              />
            ))}
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          testID="sidebar-add-project"
          leading={addProjectLeading}
          onSelect={onAddProject}
        >
          {t("sidebar.actions.addProject")}
        </DropdownMenuItem>
        <DropdownMenuSubTrigger id={HELP_PAGE_ID} testID="sidebar-help" leading={helpLeading}>
          {helpLabel}
        </DropdownMenuSubTrigger>
        <DropdownMenuItem
          testID="sidebar-nav-buttons-open"
          leading={buttonsLeading}
          onSelect={openSidebarNavButtonsSheet}
        >
          {t("sidebar.navButtons.title")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  count: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
