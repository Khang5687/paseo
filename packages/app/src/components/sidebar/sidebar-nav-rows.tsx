import { router, usePathname } from "expo-router";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import History from "lucide-react-native/icons/rotate-ccw-clock";
import NotebookPen from "lucide-react-native/icons/notebook-pen";
import Plus from "lucide-react-native/icons/plus";
import Search from "lucide-react-native/icons/search";
import Wallet from "lucide-react-native/icons/wallet";
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import {
  SidebarNavIconRowContext,
  SidebarNavIconSlotContext,
} from "@/components/sidebar/sidebar-nav-icon-button";
import { SidebarNavMoreButton } from "@/components/sidebar/sidebar-nav-more-button";
import { controlSizingForLayout, ICON_BUTTON_SIZES } from "@/components/ui/control-geometry";
import { useShortcutKeys } from "@/keyboard";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { useHostFeature } from "@/runtime/host-features";
import { IconRowOverflowStore, sidebarNavItemKeepRank } from "@/sidebar-nav/icon-row-overflow";
import {
  builtinSidebarNavLabelKey,
  builtinSidebarNavShortcutAction,
  type BuiltinSidebarNavId,
  type SidebarNavItem,
} from "@/sidebar-nav/model";
import { useSidebarNavItems } from "@/sidebar-nav/use-sidebar-nav-items";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import {
  buildNewWorkspaceRoute,
  buildNotesRoute,
  buildSchedulesRoute,
  buildSessionsRoute,
  buildSpendRoute,
} from "@/utils/host-routes";

interface SidebarNavRowProps {
  onBeforeNavigate?: () => void;
}

interface SidebarNavRowsProps extends SidebarNavRowProps {
  /** Style for the group wrapper, which the sidebar owns. */
  style?: StyleProp<ViewStyle>;
}

/** The top-level items the user keeps visible, in display order. */
export function useVisibleSidebarNavItems() {
  const { items } = useSidebarNavItems("header");
  return useMemo(() => items.filter((item) => item.visible), [items]);
}

function renderNavItem(
  item: SidebarNavItem<"header">,
  groupRef: RefObject<View | null>,
  onBeforeNavigate: (() => void) | undefined,
): ReactElement {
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
  const Row = BUILTIN_ROWS[item.id];
  return <Row key={item.key} onBeforeNavigate={onBeforeNavigate} />;
}

/**
 * Top-level sidebar navigation, ordered and filtered by the user's
 * `sidebarNavItems` preference. Renders nothing — not even the bordered group
 * wrapper — when every item is hidden.
 */
export function SidebarNavRows({ style, onBeforeNavigate }: SidebarNavRowsProps) {
  const visibleItems = useVisibleSidebarNavItems();
  const groupRef = useRef<View | null>(null);

  if (visibleItems.length === 0) return null;

  return (
    <View ref={groupRef} collapsable={false} style={style}>
      {visibleItems.map((item) => renderNavItem(item, groupRef, onBeforeNavigate))}
    </View>
  );
}

/**
 * The compact layout's top navigation: the same items as `SidebarNavRows`, drawn as one row of
 * round icon buttons with `trailing` (the close button) at the right. Long-pressing a button
 * names it and leads to the list where the user picks which buttons show. Buttons that do not fit
 * move into a More button at the row's end, so the row never takes a second line.
 */
export function SidebarNavIconRow({
  onBeforeNavigate,
  trailing,
}: SidebarNavRowProps & { trailing: ReactNode }) {
  const { items, setVisible } = useSidebarNavItems("header");
  const visibleItems = useMemo(() => items.filter((item) => item.visible), [items]);
  const groupRef = useRef<View | null>(null);
  const iconRow = useMemo(() => ({ items, setVisible }), [items, setVisible]);
  const [overflow] = useState(() => new IconRowOverflowStore());
  const handleButtonsLayout = useCallback(
    (event: LayoutChangeEvent) => {
      overflow.setSlots(Math.floor(event.nativeEvent.layout.width / ICON_ROW_BUTTON_SIZE));
    },
    [overflow],
  );

  return (
    <SidebarNavIconRowContext.Provider value={iconRow}>
      <View style={styles.iconRow} testID="sidebar-nav-icon-row">
        <View
          ref={groupRef}
          collapsable={false}
          style={styles.iconRowButtons}
          onLayout={handleButtonsLayout}
        >
          {visibleItems.map((item, index) => (
            <SidebarNavIconItemSlot key={item.key} store={overflow} item={item} itemOrder={index}>
              {renderNavItem(item, groupRef, onBeforeNavigate)}
            </SidebarNavIconItemSlot>
          ))}
          <SidebarNavMoreButton store={overflow} />
        </View>
        {trailing}
      </View>
    </SidebarNavIconRowContext.Provider>
  );
}

/** Every icon button of the row is this wide; the row fits as many as its width allows. */
const ICON_ROW_BUTTON_SIZE = ICON_BUTTON_SIZES.large[controlSizingForLayout(true)];

function SidebarNavIconItemSlot({
  store,
  item,
  itemOrder,
  children,
}: {
  store: IconRowOverflowStore;
  item: SidebarNavItem<"header">;
  itemOrder: number;
  children: ReactNode;
}) {
  const keepRank = sidebarNavItemKeepRank(item);
  const slot = useMemo(
    () => ({ store, itemKey: item.key, itemOrder, keepRank }),
    [store, item.key, itemOrder, keepRank],
  );
  return (
    <SidebarNavIconSlotContext.Provider value={slot}>{children}</SidebarNavIconSlotContext.Provider>
  );
}

const SidebarNewWorkspaceRow = memo(function SidebarNewWorkspaceRow({
  onBeforeNavigate,
}: SidebarNavRowProps) {
  const { t } = useTranslation();
  const shortcutKeys = useShortcutKeys(builtinSidebarNavShortcutAction("new-workspace"));
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const activeWorkspaceServerId = activeWorkspaceSelection?.serverId ?? null;
  const activeWorkspaceId = activeWorkspaceSelection?.workspaceId ?? null;
  const activeWorkspace = useWorkspace(activeWorkspaceServerId, activeWorkspaceId);
  const supportsWorkspaceMultiplicity = useHostFeature(
    activeWorkspaceServerId,
    "workspaceMultiplicity",
  );
  const canUseActiveWorkspaceContext = Boolean(
    activeWorkspace &&
    (supportsWorkspaceMultiplicity || canCreateWorktreeForProjectKind(activeWorkspace.projectKind)),
  );

  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(
      activeWorkspaceServerId
        ? buildNewWorkspaceRoute(
            activeWorkspace && canUseActiveWorkspaceContext
              ? {
                  serverId: activeWorkspaceServerId,
                  sourceDirectory: activeWorkspace.projectRootPath,
                  projectId: activeWorkspace.projectId,
                }
              : { serverId: activeWorkspaceServerId },
          )
        : buildNewWorkspaceRoute(),
    );
  }, [activeWorkspace, activeWorkspaceServerId, canUseActiveWorkspaceContext, onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={Plus}
      label={t(builtinSidebarNavLabelKey("new-workspace"))}
      onPress={handlePress}
      testID="sidebar-global-new-workspace"
      variant="compact"
      shortcutKeys={shortcutKeys}
    />
  );
});

function SidebarHistoryRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildSessionsRoute());
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={History}
      label={t(builtinSidebarNavLabelKey("history"))}
      onPress={handlePress}
      isActive={pathname.includes("/sessions")}
      testID="sidebar-sessions"
      variant="compact"
    />
  );
}

function SidebarSearchRow() {
  const { t } = useTranslation();
  const shortcutKeys = useShortcutKeys(builtinSidebarNavShortcutAction("search"));
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const handlePress = useCallback(() => {
    setCommandCenterOpen(true);
  }, [setCommandCenterOpen]);

  return (
    <SidebarHeaderRow
      icon={Search}
      label={t(builtinSidebarNavLabelKey("search"))}
      onPress={handlePress}
      testID="sidebar-search"
      variant="compact"
      shortcutKeys={shortcutKeys}
    />
  );
}

function SidebarSchedulesRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildSchedulesRoute());
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={CalendarClock}
      label={t(builtinSidebarNavLabelKey("schedules"))}
      onPress={handlePress}
      isActive={pathname.includes("/schedules")}
      testID="sidebar-schedules"
      variant="compact"
    />
  );
}

function SidebarNotesRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(buildNotesRoute());
  }, [onBeforeNavigate]);

  return (
    <SidebarHeaderRow
      icon={NotebookPen}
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
      icon={Wallet}
      label={t(builtinSidebarNavLabelKey("spend"))}
      onPress={handlePress}
      isActive={pathname === buildSpendRoute()}
      testID="sidebar-spend"
      variant="compact"
    />
  );
}

const BUILTIN_ROWS: Record<BuiltinSidebarNavId, ComponentType<SidebarNavRowProps>> = {
  "new-workspace": SidebarNewWorkspaceRow,
  history: SidebarHistoryRow,
  search: SidebarSearchRow,
  schedules: SidebarSchedulesRow,
  notes: SidebarNotesRow,
  spend: SidebarSpendRow,
};

const styles = StyleSheet.create((theme) => ({
  iconRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: theme.spacing[2],
  },
  // One line: buttons that do not fit go into More instead of wrapping.
  iconRowButtons: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
  },
}));
