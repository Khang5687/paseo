import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ChevronsLeft from "lucide-react-native/icons/chevrons-left";
import ChevronsRight from "lucide-react-native/icons/chevrons-right";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import GripVertical from "lucide-react-native/icons/grip-vertical";
import Inbox from "lucide-react-native/icons/inbox";
import LayoutGrid from "lucide-react-native/icons/layout-grid";
import {
  createContext,
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePathname } from "expo-router";
import {
  type LayoutChangeEvent,
  type ScrollView as NativeScrollView,
  Text,
  View,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  DragHandle,
  SortableList,
  type SortableListRenderItemInfo,
  useDragScrollContainer,
} from "@/dnd";
import {
  useCanChangeProjectIcon,
  useOpenChangeProjectIcon,
} from "@/components/project-change-icon-sheet";
import { ProjectIconView } from "@/components/project-icon-view";
import { resolveProjectLastChat } from "@/components/sidebar/project-last-chat";
import { useRevealInScroll } from "@/components/sidebar/use-reveal-in-scroll";
import { useSidebarDisplayModel } from "@/components/sidebar/workspaces/model";
import { SidebarWorkspaceShortcutBadge } from "@/components/sidebar/sidebar-workspace-row-content";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ScrollView } from "@/components/ui/scroll-view";
import { DensityIcon } from "@/components/ui/density-icon";
import { Shortcut } from "@/components/ui/shortcut";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { ProjectPeek } from "@/needs-you/project-peek";
import { useShortcutKeys } from "@/keyboard";
import { useChatListOpened } from "@/hooks/use-chat-list-opened";
import { useShowProjectShortcutBadges } from "@/hooks/use-show-shortcut-badges";
import {
  type SidebarProjectEntry,
  useSidebarProjectStatusCounts,
} from "@/hooks/use-sidebar-workspaces-list";
import type { ProjectStatusCounts } from "@/hooks/sidebar-workspaces-view-model";
import {
  ProjectStatusCountList,
  ProjectStatusDots,
  useProjectStatusLabel,
} from "./project-status-dots";
import { openNeedsYou } from "@/needs-you/open";
import { useNeedsYouCount } from "@/needs-you/use-needs-you";
import { badgeCountText } from "./badge-count";
import { SidebarBadge, sidebarBadgeAccessibilityLabel } from "./sidebar-badge";
import {
  PluginProjectRailItems,
  type ProjectRailButtonProps,
  useHasPluginProjectRailItems,
} from "@/plugins/project-rail-items";
import { useOpenProjectPage } from "@/project-page/open";
import { useProjectIcons } from "@/projects/icons";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { usePanelStore } from "@/stores/panel-store";
import { useSidebarLastChatStore } from "@/stores/sidebar-last-chat-store";
import { useGetLeadingPresentation } from "@/shell-layout";
import { saveProjectStripOrder, useOpenReorderProjects } from "./project-order";
import { ProjectSnoozeSubTrigger, useProjectSnoozeMenuPages } from "./project-snooze-menu";
import { ProjectSpendMuteItem } from "@/spend/project-spend-mute-item";
import { ReorderProjectsSheet } from "./reorder-projects-sheet";
import { useSidebarRailOpenStore } from "@/stores/sidebar-rail-open-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { useSidebarQuietFoldStore } from "@/stores/sidebar-quiet-fold-store";
import { knockoutRing } from "@/styles/surface-backdrop";
import type { Theme } from "@/styles/theme";
import type { ShortcutKey } from "@/utils/format-shortcut";
import {
  formatProjectNameWithHint,
  projectIconPlaceholderLabelFromDisplayName,
} from "@/utils/project-display-name";
import { buildNeedsYouRoute } from "@/utils/host-routes";
import { isWeb } from "@/constants/platform";
import { resolveSidebarProjectIconTargets } from "@/utils/sidebar-project-row-model";
import {
  hasProjectStatusChats,
  listProjectEndMoves,
  listProjectStripMoves,
  moveProjectStripEntry,
  type ProjectStripMove,
  projectStripShortcutNumber,
  PROJECT_RAIL_WIDTH,
  shouldShowProjectStrip,
} from "./project-strip-model";
import { ProjectStatusChatsCard, ProjectStatusChatsMenuItems } from "./project-status-chats";

const RAIL_WIDTH = PROJECT_RAIL_WIDTH;
/** The open rail: room for a project name beside its icon, over the sidebar's own column. */
const RAIL_OPEN_WIDTH = 220;
const RAIL_ICON_SIZE = 28;
const CHIP_ICON_SIZE = 18;
/** The chip row's left and right padding; theme spacing 3. */
const CHIP_ROW_INSET = 12;
const PROJECT_JUMP_ACTION_ID = "paseo/sidebar.project.navigate.index";

const ThemedLayoutGrid = withUnistyles(LayoutGrid);
const ThemedEllipsis = withUnistyles(Ellipsis);
const ThemedChevronLeft = withUnistyles(ChevronLeft);
const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedChevronsLeft = withUnistyles(ChevronsLeft);
const ThemedChevronsRight = withUnistyles(ChevronsRight);
const ThemedGripVertical = withUnistyles(GripVertical);
const ThemedInbox = withUnistyles(Inbox);
const allIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/** Hover state for the docs/hover.md pattern: the outer View listens, the inner press is separate. */
function useHoverHandlers() {
  const [hovered, setHovered] = useState(false);
  const onPointerEnter = useCallback(() => setHovered(true), []);
  const onPointerLeave = useCallback(() => setHovered(false), []);
  return { hovered, onPointerEnter, onPointerLeave };
}

interface ProjectStripModel {
  /** The projects that show; `quietProjects` sit behind "More". */
  projects: SidebarProjectEntry[];
  quietProjects: SidebarProjectEntry[];
  /** Every project in the shared order, quiet ones too. */
  allProjects: SidebarProjectEntry[];
  projectKeys: string[];
  iconByViewKey: ReadonlyMap<string, string | null>;
  /** "a" in "repo1 · a": set only for projects whose name another project shares. */
  nameHints: ReadonlyMap<string, string>;
  allSelected: boolean;
  selectedKeys: ReadonlySet<string>;
}

function useProjectStripModel(): ProjectStripModel | null {
  const { allProjects, resolvedProjectFilters, stripProjects, projectNameHints } =
    useSidebarDisplayModel();
  const iconTargets = useMemo(() => resolveSidebarProjectIconTargets(allProjects), [allProjects]);
  const iconByViewKey = useProjectIcons({ projects: iconTargets });
  const projectKeys = useMemo(() => allProjects.map((project) => project.viewKey), [allProjects]);
  const selectedKeys = useMemo(() => new Set(resolvedProjectFilters), [resolvedProjectFilters]);
  if (!shouldShowProjectStrip(allProjects.length)) return null;
  return {
    projects: stripProjects.active,
    quietProjects: stripProjects.quiet,
    allProjects,
    projectKeys,
    iconByViewKey,
    nameHints: projectNameHints,
    allSelected: resolvedProjectFilters.length === 0,
    selectedKeys,
  };
}

/** The keys that jump to the project at `index`: the jump chord with its digit filled in. */
function useProjectJumpChord(index: number): ShortcutKey[][] | null {
  const chord = useShortcutKeys(PROJECT_JUMP_ACTION_ID);
  const number = projectStripShortcutNumber(index);
  return useMemo(() => {
    if (!chord || number === null) return null;
    return chord.map((step) => step.map((key) => (key === "1-9" ? String(number) : key)));
  }, [chord, number]);
}

function projectInitial(displayName: string): string {
  return projectIconPlaceholderLabelFromDisplayName(displayName).charAt(0).toUpperCase();
}

// ---------------------------------------------------------------------------
// Desktop: a vertical rail of project icons left of the sidebar
// ---------------------------------------------------------------------------

/** The room the rail takes from the sidebar's own column, 0 where it does not show. */
const SidebarProjectRailWidthContext = createContext(0);

export function useSidebarProjectRailWidth(): number {
  return useContext(SidebarProjectRailWidthContext);
}

/**
 * The desktop sidebar body: the rail on the left, the sidebar's own column beside it. Off on the
 * phone, which has the chip row instead; the wrapper stays so the column keeps its place in the
 * tree when the layout switches.
 */
export function SidebarProjectRailLayout({
  enabled = true,
  children,
}: {
  enabled?: boolean;
  children: ReactNode;
}) {
  const { allProjects } = useSidebarDisplayModel();
  const railWidth = enabled && shouldShowProjectStrip(allProjects.length) ? RAIL_WIDTH : 0;
  return (
    <View style={styles.railLayout}>
      {enabled ? <SidebarProjectRail /> : null}
      <SidebarProjectRailWidthContext value={railWidth}>
        <View style={styles.railLayoutMain}>{children}</View>
      </SidebarProjectRailWidthContext>
    </View>
  );
}

/** Set on the rail that stands alone: how it brings back the chat list its buttons act on. */
const UnfoldChatListContext = createContext<(() => void) | null>(null);

/** The rail alone, at the workspace's left edge while a file beside the chat folds the chat list. */
export function FoldedProjectRail() {
  const insets = useSafeAreaInsets();
  const unfoldChatList = usePanelStore((state) => state.openDesktopAgentList);
  const style = useMemo(
    () => [styles.foldedRail, { paddingTop: insets.top, paddingBottom: insets.bottom }],
    [insets.bottom, insets.top],
  );
  return (
    <UnfoldChatListContext value={unfoldChatList}>
      <View style={style} testID="folded-project-rail">
        <SidebarProjectRail />
      </View>
    </UnfoldChatListContext>
  );
}

function SidebarProjectRail() {
  const unfoldChatList = useContext(UnfoldChatListContext);
  const { t } = useTranslation();
  const model = useProjectStripModel();
  const showNumbers = useShowProjectShortcutBadges();
  const clearProjectFilters = useSidebarViewStore((state) => state.clearProjectFilters);
  const open = useSidebarRailOpenStore((state) => state.open) && unfoldChatList === null;
  const hasPluginItems = useHasPluginProjectRailItems();
  const needsYouOpen = useIsOnNeedsYou();
  const handleShowAll = useCallback(() => {
    clearProjectFilters();
    unfoldChatList?.();
  }, [clearProjectFilters, unfoldChatList]);

  const handleReorder = useCallback((reordered: SidebarProjectEntry[]) => {
    saveProjectStripOrder(reordered.map((project) => project.viewKey));
  }, []);
  const listScrollRef = useRef<NativeScrollView>(null);
  const { scrollProps, ScrollScope } = useDragScrollContainer({
    scrollRef: listScrollRef,
    axis: "vertical",
  });

  const renderItem = useCallback(
    ({ item, index }: SortableListRenderItemInfo<SidebarProjectEntry>) => (
      <RailProjectButton
        project={item}
        nameHint={model?.nameHints.get(item.viewKey) ?? null}
        index={index}
        projectKeys={model?.projectKeys ?? EMPTY_KEYS}
        iconDataUri={model?.iconByViewKey.get(item.viewKey) ?? null}
        selected={model?.selectedKeys.has(item.viewKey) ?? false}
        showNumber={showNumbers}
        open={open}
      />
    ),
    [
      model?.iconByViewKey,
      model?.nameHints,
      model?.projectKeys,
      model?.selectedKeys,
      open,
      showNumbers,
    ],
  );
  const quietFooter = useMemo(
    () =>
      model && model.quietProjects.length > 0 ? (
        <RailQuietFold
          projects={model.quietProjects}
          startIndex={model.projects.length}
          projectKeys={model.projectKeys}
          iconByViewKey={model.iconByViewKey}
          nameHints={model.nameHints}
          selectedKeys={model.selectedKeys}
          showNumber={showNumbers}
          open={open}
        />
      ) : null,
    [model, open, showNumbers],
  );

  if (!model) {
    if (!unfoldChatList) return null;
    return (
      <View style={styles.rail} testID="sidebar-project-rail">
        <RailOpenToggle open={false} />
        <RailNeedsYouButton open={false} />
      </View>
    );
  }

  return (
    <>
      {/* Open, the rail lies over the sidebar; the spacer keeps the sidebar's column in place. */}
      {open ? <View style={styles.railSpacer} /> : null}
      <View
        style={[styles.rail, open ? styles.railOpen : null]}
        accessibilityRole="tablist"
        accessibilityLabel={t("sidebar.projectStrip.label")}
        testID="sidebar-project-rail"
      >
        <RailOpenToggle open={open} />
        <RailNeedsYouButton open={open} />
        {/* The ring says where he is, so it leaves All while the Needs you page is open. */}
        <RailAllButton
          selected={model.allSelected && !needsYouOpen}
          onPress={handleShowAll}
          open={open}
        />
        <View style={styles.railDivider} />
        <View style={styles.railListArea}>
          <ScrollView
            ref={listScrollRef}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.railListContent}
            {...scrollProps}
          >
            <ScrollScope>
              <SortableList
                testID="sidebar-project-rail-list"
                data={model.projects}
                keyExtractor={projectViewKeyExtractor}
                renderItem={renderItem}
                onReorder={handleReorder}
                footer={quietFooter}
                handleOnly
              />
            </ScrollScope>
          </ScrollView>
        </View>
        {hasPluginItems ? (
          <View style={styles.railPluginItems} testID="sidebar-project-rail-plugins">
            <View style={styles.railDivider} />
            <PluginProjectRailItems open={open} Button={RailIconButton} />
          </View>
        ) : null}
      </View>
    </>
  );
}

const EMPTY_KEYS: string[] = [];

/** A tooltip on the closed rail, where icons carry no names. The open rail writes them out. */
function RailTooltip({
  show,
  label,
  subtext,
  chord,
  children,
}: {
  show: boolean;
  label: string;
  subtext?: string | null;
  chord?: ShortcutKey[][] | null;
  children: ReactElement;
}) {
  if (!show) return children;
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <View>
            <Text style={styles.tooltipText}>{label}</Text>
            {subtext ? <Text style={styles.tooltipSubtext}>{subtext}</Text> : null}
          </View>
          {chord ? <Shortcut chord={chord} /> : null}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * A rail project's hover: the chats behind its status dots (owner decision Q281), with its waiting
 * question under them when one waits (peek, owner decision Q94); with neither, the name tooltip.
 * The card is a hover card, so the pointer can cross onto it to open a chat or answer.
 */
function RailPeek({
  project,
  hasChats,
  waiting,
  open,
  label,
  subtext,
  chord,
  children,
}: {
  project: SidebarProjectEntry;
  hasChats: boolean;
  waiting: boolean;
  open: boolean;
  label: string;
  subtext?: string | null;
  chord?: ShortcutKey[][] | null;
  children: ReactElement;
}) {
  // A peek that is sending or showing "Sent" stays up after the project stops waiting.
  const [held, setHeld] = useState(false);
  if (!hasChats && !waiting && !held) {
    return (
      <RailTooltip show={!open} label={label} subtext={subtext} chord={chord}>
        {children}
      </RailTooltip>
    );
  }
  return (
    <HoverCard>
      <HoverCardTrigger>{children}</HoverCardTrigger>
      <HoverCardContent placement="right" alignment="start" offset={8}>
        <ProjectStatusChatsCard
          project={project}
          chord={chord}
          testID={`sidebar-project-rail-chats-${project.viewKey}`}
        />
        {waiting || held ? (
          <View style={styles.railPeekDivider}>
            <ProjectPeek
              hosts={project.hosts}
              onHoldChange={setHeld}
              testID={`sidebar-project-rail-peek-${project.viewKey}`}
            />
          </View>
        ) : null}
      </HoverCardContent>
    </HoverCard>
  );
}

/** The rail's first button: » opens the rail over the sidebar, « Collapse closes it. */
function RailOpenToggle({ open }: { open: boolean }) {
  // Keyed by state: the toggle changes size under a still pointer, which fires no pointerleave,
  // so a fresh hover state per open/closed keeps the old hover from sticking.
  return <RailOpenToggleButton key={open ? "open" : "closed"} open={open} />;
}

function useRailToggleLabel(open: boolean, folded: boolean): string {
  const { t } = useTranslation();
  if (folded) return t("shell.menu.open");
  return open ? t("sidebar.projectStrip.collapseRail") : t("sidebar.projectStrip.openRail");
}

function RailOpenToggleButton({ open }: { open: boolean }) {
  const { hovered, onPointerEnter, onPointerLeave } = useHoverHandlers();
  const setOpen = useSidebarRailOpenStore((state) => state.setOpen);
  const unfoldChatList = useContext(UnfoldChatListContext);
  const handlePress = useCallback(() => {
    if (unfoldChatList) unfoldChatList();
    else setOpen(!open);
  }, [open, setOpen, unfoldChatList]);
  const label = useRailToggleLabel(open, unfoldChatList !== null);
  return (
    <View
      style={[styles.railItem, open ? styles.railItemOpen : null]}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <RailTooltip show={!open} label={label}>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={label}
          aria-expanded={open}
          highlightStyle={styles.railButtonPressed}
          onPress={handlePress}
          style={[
            open ? styles.railRow : styles.railToggleButton,
            hovered ? styles.railButtonHovered : null,
          ]}
          testID="sidebar-project-rail-toggle"
        >
          <View style={styles.railToggleIcon}>
            {open ? (
              <ThemedChevronsLeft size={16} uniProps={allIconMapping} />
            ) : (
              <ThemedChevronsRight size={16} uniProps={allIconMapping} />
            )}
          </View>
          {open ? <Text style={styles.railRowMutedText}>{label}</Text> : null}
        </PressHighlight>
      </RailTooltip>
    </View>
  );
}

/**
 * The rail's "More": projects with no chat activity for 3 days. Opening it lists them under
 * it; they don't drag, since the drag order is the order of the projects that show.
 */
function RailQuietFold({
  projects,
  startIndex,
  projectKeys,
  iconByViewKey,
  nameHints,
  selectedKeys,
  showNumber,
  open,
}: {
  projects: SidebarProjectEntry[];
  startIndex: number;
  projectKeys: string[];
  iconByViewKey: ReadonlyMap<string, string | null>;
  nameHints: ReadonlyMap<string, string>;
  selectedKeys: ReadonlySet<string>;
  showNumber: boolean;
  open: boolean;
}) {
  const { t } = useTranslation();
  const { hovered, onPointerEnter, onPointerLeave } = useHoverHandlers();
  const foldOpen = useSidebarQuietFoldStore((state) => state.open);
  const toggle = useSidebarQuietFoldStore((state) => state.toggle);
  const label = t("sidebar.projectStrip.quietMore", { count: projects.length });
  return (
    <View testID="sidebar-project-rail-quiet">
      <View style={styles.railDivider} />
      <View
        style={[styles.railItem, open ? styles.railItemOpen : null]}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        <RailTooltip show={!open} label={label}>
          <PressHighlight
            accessibilityRole="button"
            accessibilityLabel={label}
            aria-expanded={foldOpen}
            highlightStyle={styles.railButtonPressed}
            onPress={toggle}
            style={[
              open ? styles.railRow : styles.railButton,
              hovered || foldOpen ? styles.railButtonHovered : null,
            ]}
            testID="sidebar-project-rail-more"
          >
            <View style={styles.railAllIcon}>
              <ThemedEllipsis size={16} uniProps={allIconMapping} />
            </View>
            {open ? (
              <Text style={styles.railRowMutedText} numberOfLines={1}>
                {label}
              </Text>
            ) : (
              <View style={styles.quietCountFloating} pointerEvents="none">
                <Text style={styles.quietCountText}>{projects.length}</Text>
              </View>
            )}
          </PressHighlight>
        </RailTooltip>
      </View>
      {foldOpen
        ? projects.map((project, index) => (
            <RailProjectButton
              key={project.viewKey}
              project={project}
              nameHint={nameHints.get(project.viewKey) ?? null}
              index={startIndex + index}
              projectKeys={projectKeys}
              iconDataUri={iconByViewKey.get(project.viewKey) ?? null}
              selected={selectedKeys.has(project.viewKey)}
              showNumber={showNumber}
              open={open}
            />
          ))
        : null}
    </View>
  );
}

function projectViewKeyExtractor(project: SidebarProjectEntry): string {
  return project.viewKey;
}

function RailAllButton({
  selected,
  onPress,
  open,
}: {
  selected: boolean;
  onPress: () => void;
  open: boolean;
}) {
  const { t } = useTranslation();
  const { hovered, onPointerEnter, onPointerLeave } = useHoverHandlers();
  const label = t("sidebar.projectStrip.allProjects");
  return (
    <View
      style={[styles.railItem, open ? styles.railItemOpen : null]}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <RailTooltip show={!open} label={label}>
        <PressHighlight
          accessibilityRole="tab"
          accessibilityLabel={label}
          aria-selected={selected}
          highlightStyle={styles.railButtonPressed}
          onPress={onPress}
          style={[
            open ? styles.railRow : styles.railButton,
            hovered && !selected ? styles.railButtonHovered : null,
            selected ? styles.railButtonSelected : null,
          ]}
          testID="sidebar-project-rail-all"
        >
          <View style={styles.railAllIcon}>
            <ThemedLayoutGrid size={16} uniProps={allIconMapping} />
          </View>
          {open ? (
            <Text style={styles.railRowText} numberOfLines={1}>
              {label}
            </Text>
          ) : null}
        </PressHighlight>
      </RailTooltip>
    </View>
  );
}

function useIsOnNeedsYou(): boolean {
  return usePathname() === buildNeedsYouRoute();
}

/**
 * Needs you, above All (owner decisions Q91, Q98): every chat waiting on you, on one page. The
 * purple number counts those chats plus what plugins add, such as late tasks.
 */
function RailNeedsYouButton({ open }: { open: boolean }) {
  const { t } = useTranslation();
  const { hovered, onPointerEnter, onPointerLeave } = useHoverHandlers();
  const count = useNeedsYouCount();
  const selected = useIsOnNeedsYou();
  const label = t("needsYou.title");
  return (
    <View
      style={[styles.railItem, open ? styles.railItemOpen : null]}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <RailTooltip show={!open} label={label}>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={t("needsYou.railLabel", { count })}
          // The web marks the open page as current: `aria-selected` is not allowed on a button.
          // Native keeps the selected state, which screen readers announce.
          aria-selected={isWeb ? undefined : selected}
          aria-current={isWeb && selected ? "page" : undefined}
          highlightStyle={styles.railButtonPressed}
          onPress={openNeedsYou}
          style={[
            open ? styles.railRow : styles.railButton,
            hovered && !selected ? styles.railButtonHovered : null,
            selected ? styles.railButtonSelected : null,
          ]}
          testID="sidebar-project-rail-needs-you"
        >
          <View style={styles.railAllIcon}>
            <ThemedInbox size={16} uniProps={allIconMapping} />
          </View>
          {open ? (
            <Text style={styles.railRowText} numberOfLines={1}>
              {label}
            </Text>
          ) : null}
          {count > 0 ? (
            <View
              style={open ? styles.needsYouCount : styles.needsYouCountFloating}
              pointerEvents="none"
              testID="sidebar-needs-you-count"
            >
              <Text style={styles.needsYouCountText}>{badgeCountText(count)}</Text>
            </View>
          ) : null}
        </PressHighlight>
      </RailTooltip>
    </View>
  );
}

/** A plugin's rail button: its icon in the same square as All, and its badge on the corner. */
function RailIconButton({
  icon,
  label,
  open,
  selected,
  badge,
  onPress,
  testID,
}: ProjectRailButtonProps) {
  const { hovered, onPointerEnter, onPointerLeave } = useHoverHandlers();
  return (
    <View
      style={[styles.railItem, open ? styles.railItemOpen : null]}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <RailTooltip show={!open} label={label}>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={sidebarBadgeAccessibilityLabel(label, badge)}
          aria-selected={isWeb ? undefined : selected}
          aria-current={isWeb && selected ? "page" : undefined}
          highlightStyle={styles.railButtonPressed}
          onPress={onPress}
          style={[
            open ? styles.railRow : styles.railButton,
            hovered && !selected ? styles.railButtonHovered : null,
            selected ? styles.railButtonSelected : null,
          ]}
          testID={testID}
        >
          <View style={styles.railAllIcon}>
            <DensityIcon
              icon={icon}
              size="sm"
              color={selected ? "foreground" : "foregroundMuted"}
            />
          </View>
          {open ? (
            <Text style={styles.railRowText} numberOfLines={1}>
              {label}
            </Text>
          ) : null}
          <SidebarBadge badge={badge} placement={open ? "inline" : "corner"} ownerTestID={testID} />
        </PressHighlight>
      </RailTooltip>
    </View>
  );
}

/** The phone's Needs you: the first chip in the row, before All. */
function NeedsYouChip() {
  const { t } = useTranslation();
  const count = useNeedsYouCount();
  const selected = useIsOnNeedsYou();
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={t("needsYou.railLabel", { count })}
      aria-selected={isWeb ? undefined : selected}
      aria-current={isWeb && selected ? "page" : undefined}
      highlightStyle={styles.chipPressed}
      onPress={openNeedsYou}
      style={[styles.chip, selected ? styles.chipSelected : null]}
      testID="sidebar-project-chip-needs-you"
    >
      <ThemedInbox size={14} uniProps={allIconMapping} />
      <Text style={styles.chipText}>{t("needsYou.title")}</Text>
      {count > 0 ? (
        <View style={styles.needsYouCount} testID="sidebar-needs-you-chip-count">
          <Text style={styles.needsYouCountText}>{badgeCountText(count)}</Text>
        </View>
      ) : null}
    </PressHighlight>
  );
}

const RailProjectButton = memo(function RailProjectButton({
  project,
  nameHint,
  index,
  projectKeys,
  iconDataUri,
  selected,
  showNumber,
  open,
}: {
  project: SidebarProjectEntry;
  nameHint: string | null;
  index: number;
  projectKeys: string[];
  iconDataUri: string | null;
  selected: boolean;
  showNumber: boolean;
  /** The open rail: a row with the name beside the icon, instead of the icon alone. */
  open: boolean;
}) {
  const label = formatProjectNameWithHint(project.projectName, nameHint);
  const { t } = useTranslation();
  const { hovered, onPointerEnter, onPointerLeave } = useHoverHandlers();
  const showOnlyProject = useSidebarViewStore((state) => state.showOnlyProject);
  const setRailOpen = useSidebarRailOpenStore((state) => state.setOpen);
  const statusCounts = useSidebarProjectStatusCounts(project.workspaces);
  const statusLabel = useProjectStatusLabel(statusCounts);
  const chord = useProjectJumpChord(index);
  const shortcutNumber = projectStripShortcutNumber(index);
  const rememberedChat = useSidebarLastChatStore((state) => state.byProject[project.viewKey]);
  const moves = listProjectEndMoves({ projectKeys, viewKey: project.viewKey });
  const menuPages = useProjectSnoozeMenuPages(project);
  const unfoldChatList = useContext(UnfoldChatListContext);
  const getLeadingPresentation = useGetLeadingPresentation();
  // Beside the open chat, a click goes back to where you were in that project. A list that lies
  // over the chat (an upright tablet) would close on that, so there you pick the chat yourself.
  const handlePress = useCallback(() => {
    unfoldChatList?.();
    showOnlyProject(project.viewKey);
    if (getLeadingPresentation() === "overlay") return;
    const lastChat = resolveProjectLastChat(project, rememberedChat);
    if (lastChat) navigateToWorkspace(lastChat);
  }, [getLeadingPresentation, project, rememberedChat, showOnlyProject, unfoldChatList]);
  const handleReorder = useCallback(() => {
    unfoldChatList?.();
    setRailOpen(true);
  }, [setRailOpen, unfoldChatList]);

  return (
    <View
      style={[styles.railItem, open ? styles.railItemOpen : null]}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <ContextMenu>
        <ContextMenuTrigger contextOnly>
          <DragHandle variant="container" testID={`sidebar-project-rail-handle-${project.viewKey}`}>
            <RailPeek
              project={project}
              hasChats={hasProjectStatusChats(statusCounts)}
              waiting={statusCounts.needsInput + statusCounts.command > 0}
              open={open}
              label={label}
              subtext={statusLabel}
              chord={chord}
            >
              <PressHighlight
                accessibilityRole="tab"
                accessibilityLabel={statusLabel ? `${label}, ${statusLabel}` : label}
                aria-selected={selected}
                highlightStyle={styles.railButtonPressed}
                onPress={handlePress}
                style={[
                  open ? styles.railRow : styles.railButton,
                  hovered && !selected ? styles.railButtonHovered : null,
                  selected ? styles.railButtonSelected : null,
                ]}
                testID={`sidebar-project-rail-item-${project.viewKey}`}
              >
                <RailProjectFace
                  project={project}
                  nameHint={nameHint}
                  iconDataUri={iconDataUri}
                  open={open}
                  statusCounts={statusCounts}
                  shortcutNumber={showNumber ? shortcutNumber : null}
                />
              </PressHighlight>
            </RailPeek>
          </DragHandle>
        </ContextMenuTrigger>
        <ContextMenuContent
          align="start"
          width={260}
          pages={menuPages}
          testID={`sidebar-project-rail-menu-${project.viewKey}`}
        >
          <ProjectStatusChatsMenuItems project={project} testIDPrefix="sidebar-project-rail-chat" />
          {moves.map((move) => (
            <ProjectMoveItem
              key={move}
              move={move}
              projectKeys={projectKeys}
              viewKey={project.viewKey}
              testIDPrefix="sidebar-project-rail-move"
            />
          ))}
          {/* On the desktop you reorder by dragging on the open rail. */}
          {open ? null : (
            <ContextMenuItem onSelect={handleReorder} testID="sidebar-project-rail-reorder">
              {t("sidebar.projectStrip.reorderProjects")}
            </ContextMenuItem>
          )}
          <ProjectSnoozeSubTrigger project={project} />
          <ProjectSpendMuteItem project={project} />
        </ContextMenuContent>
      </ContextMenu>
    </View>
  );
});

/**
 * What a rail project button shows: the icon with a dot per busy chat; open, the name, the exact
 * counts and a grip.
 */
function RailProjectFace({
  project,
  nameHint,
  iconDataUri,
  open,
  statusCounts,
  shortcutNumber,
}: {
  project: SidebarProjectEntry;
  nameHint: string | null;
  iconDataUri: string | null;
  open: boolean;
  statusCounts: ProjectStatusCounts;
  shortcutNumber: number | null;
}) {
  return (
    <>
      <ProjectIconView
        iconDataUri={iconDataUri}
        initial={projectInitial(project.projectName)}
        projectViewKey={project.viewKey}
        size={RAIL_ICON_SIZE}
        textStyle={styles.railIconText}
      />
      {open ? (
        <>
          <Text style={styles.railRowText} numberOfLines={1}>
            {project.projectName}
            {nameHint ? <Text style={styles.nameHint}>{` · ${nameHint}`}</Text> : null}
          </Text>
          <ProjectStatusCountList counts={statusCounts} />
          <ThemedGripVertical size={14} uniProps={allIconMapping} />
        </>
      ) : (
        <ProjectStatusDots counts={statusCounts} direction="column" />
      )}
      {shortcutNumber !== null ? (
        <View style={styles.railNumber} pointerEvents="none" testID="sidebar-project-rail-number">
          <SidebarWorkspaceShortcutBadge number={shortcutNumber} />
        </View>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Compact: two horizontal chip rows at the top of the sidebar
// ---------------------------------------------------------------------------

/**
 * Deals the chips out over two rows in order, a column at a time: 1 top, 2 bottom, 3 top. The first
 * screen then shows the first projects of both rows, so the ones the user put first stay in view.
 */
function dealIntoTwoRows<T>(items: readonly T[]): [T[], T[]] {
  const top: T[] = [];
  const bottom: T[] = [];
  items.forEach((item, index) => (index % 2 === 0 ? top : bottom).push(item));
  return [top, bottom];
}

export function SidebarProjectChipRow() {
  const needsYouOpen = useIsOnNeedsYou();
  const { t } = useTranslation();
  const model = useProjectStripModel();
  const showNumbers = useShowProjectShortcutBadges();
  const clearProjectFilters = useSidebarViewStore((state) => state.clearProjectFilters);
  const quietOpen = useSidebarQuietFoldStore((state) => state.open);
  const toggleQuiet = useSidebarQuietFoldStore((state) => state.toggle);
  // The rows sit inside the sidebar's vertical list, in one scroll view, so they scroll sideways
  // together. It comes from ui/scroll-view, which keeps a sideways drag on it from opening or
  // closing any panel for the whole drag, also when the list starts scrolling under the finger
  // (see docs/mobile-panels.md).
  const chipScrollRef = useRef<NativeScrollView>(null);
  // "More" sits near the rows' end, so the quiet chips it opens land past the right edge. Opening
  // scrolls the rows so "More" and the first quiet chip, which sit in different rows, both show,
  // or the tap looks like it did nothing. When both do not fit, the quiet chip wins. The first
  // quiet chip mounts only on opening, so its layout is the moment to scroll.
  const moreXRef = useRef(0);
  const rowWidthRef = useRef(0);
  const handleRowLayout = useCallback((event: LayoutChangeEvent) => {
    rowWidthRef.current = event.nativeEvent.layout.width;
  }, []);
  // The chosen project's chip shows when the list opens. Off the screen, the list below looks as if
  // the other projects are gone.
  const chipViewportRef = useRef<View>(null);
  const topLineRef = useRef<View>(null);
  const contentWidthRef = useRef(0);
  const readContentWidth = useCallback(() => contentWidthRef.current, []);
  const scrollToChip = useCallback(
    (x: number) => chipScrollRef.current?.scrollTo({ x, animated: false }),
    [],
  );
  const {
    show: showChip,
    contentChanged,
    onTouchStart,
  } = useRevealInScroll({
    horizontal: true,
    viewportRef: chipViewportRef,
    contentRef: topLineRef,
    contentInset: CHIP_ROW_INSET,
    readContentSize: readContentWidth,
    scrollTo: scrollToChip,
  });
  const handleContentSize = useCallback(
    (width: number) => {
      contentWidthRef.current = width;
      contentChanged();
    },
    [contentChanged],
  );
  const revealRef = useRef(false);
  const handleMoreLayout = useCallback((event: LayoutChangeEvent) => {
    moreXRef.current = event.nativeEvent.layout.x;
  }, []);
  const handleQuietPress = useCallback(() => {
    revealRef.current = !quietOpen;
    toggleQuiet();
  }, [quietOpen, toggleQuiet]);
  const handleFirstQuietLayout = useCallback((event: LayoutChangeEvent) => {
    if (!revealRef.current) return;
    revealRef.current = false;
    // x values are measured inside their rows, which start at the content's left inset, so a row
    // x is the scroll offset that puts that chip at the inset.
    const { x, width } = event.nativeEvent.layout;
    const quietRightFits = x + width + 2 * CHIP_ROW_INSET - rowWidthRef.current;
    const offset = Math.max(Math.min(moreXRef.current, x), quietRightFits);
    chipScrollRef.current?.scrollTo({ x: offset, animated: true });
  }, []);

  if (!model) return null;

  const allSelected = model.allSelected && !needsYouOpen;
  const chips: ReactElement[] = [
    <NeedsYouChip key="needs-you" />,
    <PressHighlight
      key="all"
      accessibilityRole="tab"
      aria-selected={allSelected}
      highlightStyle={styles.chipPressed}
      onPress={clearProjectFilters}
      style={[styles.chip, allSelected ? styles.chipSelected : null]}
      testID="sidebar-project-chip-all"
    >
      <Text style={styles.chipText}>{t("sidebar.projectStrip.all")}</Text>
    </PressHighlight>,
  ];
  const projectChip = (project: SidebarProjectEntry, index: number) => (
    <ProjectChip
      key={project.viewKey}
      project={project}
      nameHint={model.nameHints.get(project.viewKey) ?? null}
      index={index}
      projectKeys={model.projectKeys}
      iconDataUri={model.iconByViewKey.get(project.viewKey) ?? null}
      selected={model.selectedKeys.has(project.viewKey)}
      showNumber={showNumbers}
      onShown={
        model.selectedKeys.size === 1 && model.selectedKeys.has(project.viewKey)
          ? showChip
          : undefined
      }
    />
  );
  model.projects.forEach((project, index) => chips.push(projectChip(project, index)));
  if (model.quietProjects.length > 0) {
    chips.push(
      <QuietMoreChip
        key="quiet-more"
        count={model.quietProjects.length}
        open={quietOpen}
        onPress={handleQuietPress}
        onLayout={handleMoreLayout}
      />,
    );
    if (quietOpen) {
      model.quietProjects.forEach((project, index) => {
        const quietChip = projectChip(project, model.projects.length + index);
        chips.push(
          index === 0 ? (
            <View key={project.viewKey} onLayout={handleFirstQuietLayout}>
              {quietChip}
            </View>
          ) : (
            quietChip
          ),
        );
      });
    }
  }
  const [topRow, bottomRow] = dealIntoTwoRows(chips);

  return (
    <>
      <View
        ref={chipViewportRef}
        collapsable={false}
        onTouchStart={onTouchStart}
        style={styles.chipRowContainer}
        accessibilityRole="tablist"
        accessibilityLabel={t("sidebar.projectStrip.label")}
        testID="sidebar-project-chip-row"
      >
        <ScrollView
          ref={chipScrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRowContent}
          onLayout={handleRowLayout}
          onContentSizeChange={handleContentSize}
          testID="sidebar-project-chip-scroll"
        >
          <View
            ref={topLineRef}
            collapsable={false}
            style={styles.chipLine}
            testID="sidebar-project-chip-line-top"
          >
            {topRow}
          </View>
          {bottomRow.length > 0 ? (
            <View style={styles.chipLine} testID="sidebar-project-chip-line-bottom">
              {bottomRow}
            </View>
          ) : null}
        </ScrollView>
      </View>
      <ReorderProjectsSheet
        projects={model.allProjects}
        iconByViewKey={model.iconByViewKey}
        nameHints={model.nameHints}
      />
    </>
  );
}

/** The chip rows' "More": a chip that opens the quiet projects as chips after it. */
function QuietMoreChip({
  count,
  open,
  onPress,
  onLayout,
}: {
  count: number;
  open: boolean;
  onPress: () => void;
  onLayout: (event: LayoutChangeEvent) => void;
}) {
  const { t } = useTranslation();
  return (
    <PressHighlight
      accessibilityRole="button"
      aria-expanded={open}
      highlightStyle={styles.chipPressed}
      onLayout={onLayout}
      onPress={onPress}
      style={[styles.chip, open ? styles.chipOpen : null]}
      testID="sidebar-project-chip-more"
    >
      <ThemedEllipsis size={14} uniProps={allIconMapping} />
      <Text style={styles.chipMutedText} numberOfLines={1}>
        {t("sidebar.projectStrip.quietMore", { count })}
      </Text>
      {open ? (
        <ThemedChevronLeft size={14} uniProps={allIconMapping} />
      ) : (
        <ThemedChevronRight size={14} uniProps={allIconMapping} />
      )}
    </PressHighlight>
  );
}

const MOVE_LABEL_KEYS: Record<ProjectStripMove, string> = {
  top: "sidebar.projectStrip.moveTop",
  earlier: "sidebar.projectStrip.moveEarlier",
  later: "sidebar.projectStrip.moveLater",
  bottom: "sidebar.projectStrip.moveBottom",
};

function ChosenChipAnchor({ onShown }: { onShown: (chip: View) => void }) {
  const ref = useRef<View>(null);
  const show = useCallback(() => {
    if (ref.current) onShown(ref.current);
  }, [onShown]);
  useChatListOpened(show);
  useEffect(show, [show]);
  return <View ref={ref} style={styles.chipAnchor} pointerEvents="none" collapsable={false} />;
}

const ProjectChip = memo(function ProjectChip({
  project,
  nameHint,
  index,
  projectKeys,
  iconDataUri,
  selected,
  showNumber,
  onShown,
}: {
  project: SidebarProjectEntry;
  nameHint: string | null;
  index: number;
  projectKeys: string[];
  iconDataUri: string | null;
  selected: boolean;
  showNumber: boolean;
  /** Set on the one chosen chip: called with the chip as it is chosen and as the list opens. */
  onShown?: (chip: View) => void;
}) {
  const label = formatProjectNameWithHint(project.projectName, nameHint);
  const { t } = useTranslation();
  const showOnlyProject = useSidebarViewStore((state) => state.showOnlyProject);
  const openReorder = useOpenReorderProjects();
  const closeSidebar = usePanelStore((state) => state.showMobileAgent);
  const statusCounts = useSidebarProjectStatusCounts(project.workspaces);
  const statusLabel = useProjectStatusLabel(statusCounts);
  // A peek that is sending or showing "Sent" stays up after the project stops waiting.
  const [peekHeld, setPeekHeld] = useState(false);
  const waiting = statusCounts.needsInput + statusCounts.command > 0 || peekHeld;
  const shortcutNumber = projectStripShortcutNumber(index);
  const moves = listProjectStripMoves({ projectKeys, viewKey: project.viewKey });
  const menuPages = useProjectSnoozeMenuPages(project);
  const canChangeIcon = useCanChangeProjectIcon(project);
  const handleChangeIcon = useOpenChangeProjectIcon(project);
  const handlePress = useCallback(
    () => showOnlyProject(project.viewKey),
    [project.viewKey, showOnlyProject],
  );
  const openProjectPage = useOpenProjectPage(project.viewKey, closeSidebar);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        accessibilityRole="tab"
        accessibilityLabel={statusLabel ? `${label}, ${statusLabel}` : label}
        aria-selected={selected}
        highlightStyle={styles.chipPressed}
        onPress={handlePress}
        style={[styles.chip, selected ? styles.chipSelected : null]}
        testID={`sidebar-project-chip-item-${project.viewKey}`}
      >
        {onShown ? <ChosenChipAnchor onShown={onShown} /> : null}
        {showNumber && shortcutNumber !== null ? (
          <SidebarWorkspaceShortcutBadge number={shortcutNumber} />
        ) : null}
        <ProjectIconView
          iconDataUri={iconDataUri}
          initial={projectInitial(project.projectName)}
          projectViewKey={project.viewKey}
          size={CHIP_ICON_SIZE}
          textStyle={styles.chipIconText}
        />
        <Text style={styles.chipText} numberOfLines={1}>
          {project.projectName}
          {nameHint ? <Text style={styles.nameHint}>{` · ${nameHint}`}</Text> : null}
        </Text>
        <ProjectStatusDots counts={statusCounts} direction="row" />
      </ContextMenuTrigger>
      <ContextMenuContent
        align="start"
        width={220}
        pages={menuPages}
        testID={`sidebar-project-chip-menu-${project.viewKey}`}
      >
        {/* Fork (owner q543): the hold menu's first row opens the project page. */}
        <ContextMenuItem
          onSelect={openProjectPage}
          testID={`sidebar-project-chip-open-page-${project.viewKey}`}
        >
          {t("sidebar.project.actions.openPage")}
        </ContextMenuItem>
        <ProjectStatusChatsMenuItems
          project={project}
          onOpen={closeSidebar}
          testIDPrefix="sidebar-project-chip-chat"
        />
        {/* Hold a waiting project's chip to answer its question without leaving the chat. */}
        {waiting ? (
          <ProjectPeek
            hosts={project.hosts}
            onHoldChange={setPeekHeld}
            testID={`sidebar-project-chip-peek-${project.viewKey}`}
          />
        ) : null}
        {moves.map((move) => (
          <ProjectMoveItem
            key={move}
            move={move}
            projectKeys={projectKeys}
            viewKey={project.viewKey}
            testIDPrefix="sidebar-project-chip-move"
          />
        ))}
        <ContextMenuItem onSelect={openReorder} testID="sidebar-project-chip-reorder">
          {t("sidebar.projectStrip.reorderProjects")}
        </ContextMenuItem>
        {canChangeIcon ? (
          <ContextMenuItem
            onSelect={handleChangeIcon}
            testID={`sidebar-project-chip-change-icon-${project.viewKey}`}
          >
            {t("sidebar.project.actions.changeIcon")}
          </ContextMenuItem>
        ) : null}
        <ProjectSnoozeSubTrigger project={project} />
        <ProjectSpendMuteItem project={project} />
      </ContextMenuContent>
    </ContextMenu>
  );
});

function ProjectMoveItem({
  move,
  projectKeys,
  viewKey,
  testIDPrefix,
}: {
  move: ProjectStripMove;
  projectKeys: string[];
  viewKey: string;
  testIDPrefix: string;
}) {
  const { t } = useTranslation();
  const handleSelect = useCallback(
    () => saveProjectStripOrder(moveProjectStripEntry({ projectKeys, viewKey, move })),
    [move, projectKeys, viewKey],
  );
  return (
    <ContextMenuItem onSelect={handleSelect} testID={`${testIDPrefix}-${move}`}>
      {t(MOVE_LABEL_KEYS[move])}
    </ContextMenuItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  railLayout: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
  },
  railLayoutMain: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  rail: {
    width: RAIL_WIDTH,
    flexShrink: 0,
    alignItems: "stretch",
    paddingTop: theme.spacing[2],
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
  },
  foldedRail: {
    flexShrink: 0,
    flexDirection: "row",
    backgroundColor: theme.colors.canvasSidebar,
  },
  railSpacer: {
    width: RAIL_WIDTH,
    flexShrink: 0,
  },
  railOpen: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: RAIL_OPEN_WIDTH,
    maxWidth: "100%",
    zIndex: 10,
    backgroundColor: theme.colors.surfaceSidebar,
    ...theme.shadow.md,
  },
  railItemOpen: {
    alignItems: "stretch",
    paddingHorizontal: theme.spacing[1.5],
  },
  railRow: {
    position: "relative",
    height: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 2,
    borderColor: "transparent",
  },
  railRowText: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  railRowMutedText: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  railToggleButton: {
    width: 38,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.lg,
  },
  railToggleIcon: {
    width: RAIL_ICON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  railDivider: {
    height: 1,
    marginHorizontal: theme.spacing[3],
    marginVertical: theme.spacing[1],
    backgroundColor: theme.colors.border,
  },
  railListContent: {
    paddingBottom: theme.spacing[2],
  },
  // The projects scroll; plugin buttons stay pinned under them at the rail's foot.
  railListArea: {
    flex: 1,
    minHeight: 0,
  },
  railPluginItems: {
    paddingBottom: theme.spacing[2],
  },
  railItem: {
    position: "relative",
    alignItems: "center",
    paddingVertical: 2,
  },
  railButton: {
    position: "relative",
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.lg,
    borderWidth: 2,
    borderColor: "transparent",
  },
  railButtonHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  railButtonSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    borderColor: theme.colors.accent,
  },
  railButtonPressed: {
    backgroundColor: theme.colors.surface2,
  },
  railAllIcon: {
    width: RAIL_ICON_SIZE,
    height: RAIL_ICON_SIZE,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  railIconText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  railNumber: {
    position: "absolute",
    left: -4,
    bottom: -4,
  },
  quietCountFloating: {
    position: "absolute",
    top: -5,
    right: -5,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.full,
    ...knockoutRing(theme.colors.canvasSidebar, { size: 20, width: 2 }),
    backgroundColor: theme.colors.surface2,
  },
  quietCountText: {
    color: theme.colors.foregroundMuted,
    fontSize: 10,
    fontWeight: theme.fontWeight.semibold,
    lineHeight: 12,
  },
  needsYouCount: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.signature,
  },
  needsYouCountFloating: {
    position: "absolute",
    top: -5,
    right: -5,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.full,
    ...knockoutRing(theme.colors.canvasSidebar, { size: 20, width: 2 }),
    backgroundColor: theme.colors.signature,
  },
  needsYouCountText: {
    color: theme.colors.palette.white,
    fontSize: 10,
    fontWeight: theme.fontWeight.semibold,
    lineHeight: 12,
  },
  // The waiting question under the chat list in the rail's hover card.
  railPeekDivider: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.borderAccent,
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  tooltipSubtext: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  chipRowContainer: {
    flexShrink: 0,
  },
  chipRowContent: {
    flexDirection: "column",
    gap: theme.spacing[2],
    paddingHorizontal: CHIP_ROW_INSET,
    paddingVertical: theme.spacing[2],
  },
  chipAnchor: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  chipLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  chip: {
    height: 32,
    maxWidth: 200,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  chipSelected: {
    backgroundColor: theme.colors.surfaceSidebarSelected,
    borderColor: theme.colors.accent,
  },
  chipPressed: {
    backgroundColor: theme.colors.surface2,
  },
  chipOpen: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  chipIconText: {
    fontSize: 10,
    fontWeight: theme.fontWeight.semibold,
  },
  chipText: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  chipMutedText: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  // The folder part of "repo1 · a"; the name keeps its weight, the hint steps back.
  nameHint: {
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
}));
