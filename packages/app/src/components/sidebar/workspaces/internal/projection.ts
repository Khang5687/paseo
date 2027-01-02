import equal from "fast-deep-equal";
import {
  createWorkspaceVisibilityPolicy,
  partitionSidebarGroupRows,
  resolveSidebarGroupVisibility,
} from "@/components/sidebar/sidebar-group-visibility";
import { resolveUngroupedSortForHosts } from "@/components/sidebar/sidebar-sort";
import {
  createWorkspaceRowNester,
  inheritParentPins,
  splitThreadHeads,
  type WorkspaceRowNester,
} from "@/components/sidebar/workspace-nesting";
import { buildStatusGroups, type StatusGroup } from "@/hooks/sidebar-status-view-model";
import { sortUngroupedWorkspaces } from "@/hooks/sidebar-ungrouped-view-model";
import {
  splitPinnedSidebarGroups,
  type PinnedSidebarGroups,
  type PinnedSidebarKeys,
} from "@/hooks/use-sidebar-pins";
import type {
  SidebarProjectEntry,
  SidebarStateBucket,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import type { HostBadgeModel } from "@/hosts/appearance";
import { projectIconForViewKey } from "@/projects/icons";
import type { HostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import { formatProjectNameWithHint } from "@/utils/project-display-name";
import { aggregateSidebarStateBuckets } from "@/utils/sidebar-agent-state";
import {
  resolveCapableProjectHosts,
  resolveNoProjectNewWorkspaceServerId,
  type SidebarProjectHostTarget,
} from "@/utils/sidebar-project-row-model";
import {
  buildSidebarShortcutSections,
  type SidebarShortcutModel,
  type SidebarShortcutSection,
} from "@/utils/sidebar-shortcuts";
import type {
  Block,
  CreateTarget,
  Fold,
  Header,
  Mark,
  ProjectHeaderMenu,
  ProjectionInput,
  RowOrder,
  SectionBodySpacing,
  SectionOrder,
  SectionRowVisibility,
  SidebarProjection,
  SidebarProjectionInput,
  SidebarRowPlacement,
  SidebarSection,
  WorkspaceRef,
} from "./types";

const UNGROUPED_GROUP_KEY = "all";
/** The project-mode group of workspaces that belong to no project. Folds like any group. */
export const NO_PROJECT_GROUP_KEY = "no-project";
export const PINNED_EXPAND_KEY = "pinned";

const PINNED_VISIBILITY_POLICY = { kind: "pinned" } as const;

const EMPTY_BLOCKS: readonly Block[] = [];
const EMPTY_SECTIONS: readonly SidebarSection[] = [];
const EMPTY_ROWS: readonly SidebarRowPlacement[] = [];
const EMPTY_PARENT_KEYS: ReadonlyMap<string, string> = new Map();
const EMPTY_EXPANDED_THREADS: ReadonlySet<string> = new Set();

interface ProjectionReuseIndex {
  sections: Map<string, SidebarSection>;
  rows: Map<string, SidebarRowPlacement>;
}

function buildReuseIndex(previous: SidebarProjection | undefined): ProjectionReuseIndex {
  const sections = new Map<string, SidebarSection>();
  const rows = new Map<string, SidebarRowPlacement>();
  if (!previous) return { sections, rows };

  const indexRowList = (sectionKey: string, items: readonly SidebarRowPlacement[]) => {
    for (const row of items) {
      rows.set(`${sectionKey}\u0000${row.key}`, row);
    }
  };

  const visit = (section: SidebarSection) => {
    sections.set(section.key, section);
    if (section.rows) {
      switch (section.rows.kind) {
        case "all":
          indexRowList(section.key, section.rows.items);
          break;
        case "collapsed":
          indexRowList(section.key, section.rows.hiddenItems);
          break;
        case "truncated":
          indexRowList(section.key, section.rows.allItems);
          break;
      }
    }
    for (const block of section.body) {
      if (block.kind === "sections") {
        for (const child of block.items) {
          visit(child);
        }
      }
    }
  };

  for (const section of previous.sections) {
    visit(section);
  }
  return { sections, rows };
}

function areFoldsEqual(a: Fold, b: Fold): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "project" && b.kind === "project") return a.viewKey === b.viewKey;
  if (a.kind === "group" && b.kind === "group") return a.key === b.key;
  return true;
}

function areMarksEqual(a: Mark | null, b: Mark | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "icon" && b.kind === "icon") {
    return (
      a.viewKey === b.viewKey &&
      a.uri === b.uri &&
      a.status === b.status &&
      a.waiting === b.waiting &&
      a.commandsOnly === b.commandsOnly
    );
  }
  if (a.kind === "bucket" && b.kind === "bucket") {
    return a.bucket === b.bucket && a.commandsOnly === b.commandsOnly;
  }
  return true;
}

function areProjectHostTargetEqual(
  left: SidebarProjectHostTarget,
  right: SidebarProjectHostTarget,
): boolean {
  return (
    left.serverId === right.serverId &&
    left.projectId === right.projectId &&
    left.iconWorkingDir === right.iconWorkingDir
  );
}

function areProjectHostTargetsEqual(
  a: readonly SidebarProjectHostTarget[],
  b: readonly SidebarProjectHostTarget[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!areProjectHostTargetEqual(a[i]!, b[i]!)) {
      return false;
    }
  }
  return true;
}

function areCreateTargetsEqual(a: CreateTarget | null, b: CreateTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "noProject" && b.kind === "noProject") {
    return (
      a.fallbackServerId === b.fallbackServerId &&
      a.testID === b.testID &&
      areArraysShallowEqual(a.connectedCapableServerIds, b.connectedCapableServerIds)
    );
  }
  if (a.kind === "inProject" && b.kind === "inProject") {
    return (
      a.displayName === b.displayName &&
      a.testID === b.testID &&
      a.ghostTestID === b.ghostTestID &&
      areProjectHostTargetEqual(a.fallbackHost, b.fallbackHost) &&
      areProjectHostTargetsEqual(a.connectedHosts, b.connectedHosts)
    );
  }
  return false;
}

function areMenusEqual(a: ProjectHeaderMenu | null, b: ProjectHeaderMenu | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.viewKey === b.viewKey &&
    a.projectName === b.projectName &&
    (a.hosts === b.hosts || equal(a.hosts, b.hosts))
  );
}

function areHostBadgesEqual(a: HostBadgeModel | null, b: HostBadgeModel | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.serverId === b.serverId &&
    a.label === b.label &&
    a.color === b.color &&
    a.icon === b.icon &&
    a.showLabel === b.showLabel
  );
}

function reuseHeader(prev: Header | null | undefined, next: Header | null): Header | null {
  if (!prev || !next) return next;
  if (
    prev.level === next.level &&
    prev.title === next.title &&
    prev.titleHint === next.titleHint &&
    prev.label === next.label &&
    prev.collapsed === next.collapsed &&
    prev.chevron === next.chevron &&
    prev.ruled === next.ruled &&
    prev.showRule === next.showRule &&
    prev.displayMenu === next.displayMenu &&
    prev.testID === next.testID &&
    prev.inlineChevronTestID === next.inlineChevronTestID &&
    areFoldsEqual(prev.fold, next.fold) &&
    areMarksEqual(prev.mark, next.mark) &&
    areCreateTargetsEqual(prev.create, next.create) &&
    areMenusEqual(prev.menu, next.menu)
  ) {
    return prev;
  }
  return next;
}

function areRowOrdersEqual(a: RowOrder | null, b: RowOrder | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "workspaces" && b.kind === "workspaces") return a.viewKey === b.viewKey;
  return true;
}

function areSectionOrdersEqual(a: SectionOrder | null, b: SectionOrder | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind;
}

function areArraysShallowEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function reuseBlock(prev: Block | undefined, next: Block): Block {
  if (!prev || prev.kind !== next.kind) return next;
  if (prev.kind === "sections" && next.kind === "sections") {
    if (
      prev.testID === next.testID &&
      areSectionOrdersEqual(prev.order, next.order) &&
      areArraysShallowEqual(prev.items, next.items)
    ) {
      return prev;
    }
    return next;
  }
  return reuseLeafBlock(prev, next);
}

/** Blocks without child items: empty states, create rows, and the fork's quiet fold and hint. */
function reuseLeafBlock(prev: Block, next: Block): Block {
  if (prev.kind === "empty" && next.kind === "empty") {
    return prev.view === next.view ? prev : next;
  }
  if (prev.kind === "create" && next.kind === "create") {
    return areCreateTargetsEqual(prev.target, next.target) ? prev : next;
  }
  if (prev.kind === "quietFold" && next.kind === "quietFold") {
    return prev.count === next.count && prev.open === next.open ? prev : next;
  }
  if (prev.kind === "hint" && next.kind === "hint") {
    return prev.text === next.text && prev.testID === next.testID ? prev : next;
  }
  return next;
}

function areBodySpacingsEqual(
  a: SectionBodySpacing | undefined,
  b: SectionBodySpacing | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.first === b.first && a.last === b.last;
}

function areTruncatedRowsEqual(
  prev: Extract<SectionRowVisibility, { kind: "truncated" }>,
  next: Extract<SectionRowVisibility, { kind: "truncated" }>,
): boolean {
  return (
    prev.expanded === next.expanded &&
    prev.listTestID === next.listTestID &&
    prev.moreTestID === next.moreTestID &&
    areRowOrdersEqual(prev.order, next.order) &&
    areArraysShallowEqual(prev.allItems, next.allItems) &&
    areArraysShallowEqual(prev.baselineItems, next.baselineItems) &&
    areArraysShallowEqual(prev.overflowItems, next.overflowItems)
  );
}

function reuseSectionRowVisibility(
  prev: SectionRowVisibility | null,
  next: SectionRowVisibility | null,
): SectionRowVisibility | null {
  if (prev === next) return prev;
  if (!prev || !next || prev.kind !== next.kind) return next;
  if (prev.kind === "all" && next.kind === "all") {
    const isSame =
      prev.listTestID === next.listTestID &&
      areRowOrdersEqual(prev.order, next.order) &&
      areArraysShallowEqual(prev.items, next.items);
    return isSame ? prev : next;
  }
  if (prev.kind === "collapsed" && next.kind === "collapsed") {
    const isSame =
      prev.leadingListTestID === next.leadingListTestID &&
      areArraysShallowEqual(prev.hiddenItems, next.hiddenItems);
    return isSame ? prev : next;
  }
  if (prev.kind === "truncated" && next.kind === "truncated") {
    return areTruncatedRowsEqual(prev, next) ? prev : next;
  }
  return next;
}

function reuseSection(reuse: ProjectionReuseIndex, next: SidebarSection): SidebarSection {
  const prev = reuse.sections.get(next.key);
  if (!prev) return next;

  const header = reuseHeader(prev.header, next.header);
  const rows = reuseSectionRowVisibility(prev.rows, next.rows);
  let body: readonly Block[];
  if (next.body.length === 0) {
    body = prev.body.length === 0 ? prev.body : EMPTY_BLOCKS;
  } else {
    let allBlocksSame = prev.body.length === next.body.length;
    const merged: Block[] = [];
    for (let i = 0; i < next.body.length; i += 1) {
      const reused = reuseBlock(prev.body[i], next.body[i]!);
      merged.push(reused);
      if (reused !== prev.body[i]) {
        allBlocksSame = false;
      }
    }
    body = allBlocksSame ? prev.body : merged;
  }

  if (
    prev.key === next.key &&
    prev.orderKey === next.orderKey &&
    prev.expandKey === next.expandKey &&
    prev.header === header &&
    prev.rows === rows &&
    prev.body === body &&
    prev.layout === next.layout &&
    areBodySpacingsEqual(prev.bodySpacing, next.bodySpacing) &&
    prev.accessibilityLabel === next.accessibilityLabel &&
    prev.testID === next.testID
  ) {
    return prev;
  }

  return {
    ...next,
    header,
    rows,
    body,
  };
}

function reuseRow(reuse: ProjectionReuseIndex, sectionKey: string, next: SidebarRowPlacement) {
  const prev = reuse.rows.get(`${sectionKey}\u0000${next.key}`);
  if (!prev) return next;
  const projectSame =
    prev.project === next.project ||
    (prev.project !== null &&
      next.project !== null &&
      prev.project.name === next.project.name &&
      prev.project.icon === next.project.icon);
  if (
    prev.key === next.key &&
    projectSame &&
    areHostBadgesEqual(prev.hostBadge, next.hostBadge) &&
    prev.canPin === next.canPin &&
    prev.nestingDepth === next.nestingDepth &&
    prev.childWorkspaceCount === next.childWorkspaceCount
  ) {
    return prev;
  }
  return next;
}

function reuseShortcuts(
  prev: SidebarShortcutModel | undefined,
  next: SidebarShortcutModel,
): SidebarShortcutModel {
  if (!prev) return next;
  if (prev.shortcutTargets.length !== next.shortcutTargets.length) return next;
  for (let i = 0; i < next.shortcutTargets.length; i += 1) {
    const p = prev.shortcutTargets[i];
    const n = next.shortcutTargets[i];
    if (!p || !n || p.serverId !== n.serverId || p.workspaceId !== n.workspaceId) {
      return next;
    }
  }
  return prev;
}

/**
 * Gates cold root `/` route params out of project-mode highlighting, collapsed peeks, and
 * promoted overflow leaders until a workspace route or Settings visit is active. Status/None
 * preserve their direct selection behavior.
 */
export function resolveEffectiveSidebarSelection(input: {
  selected: WorkspaceRef | null;
  selectionEnabled: boolean;
  groupMode: SidebarGroupMode;
}): WorkspaceRef | null {
  if (input.groupMode === "project" && !input.selectionEnabled) {
    return null;
  }
  return input.selected;
}

export function resolveNoProjectCreateServerId(
  target: Extract<CreateTarget, { kind: "noProject" }>,
  activeServerId: string | null,
): string {
  if (activeServerId && target.connectedCapableServerIds.includes(activeServerId)) {
    return activeServerId;
  }
  return target.fallbackServerId;
}

interface DynamicGroupingResult {
  statusGroups: StatusGroup[];
  ungroupedRows: SidebarWorkspaceEntry[];
}

/**
 * Fork: groups and sorts only the rows that head a thread; a child row follows its parent into the
 * parent's group, the same place it has in project mode, whatever its own status.
 */
function buildDynamicGrouping(
  input: SidebarProjectionInput,
  pinnedKeys: PinnedSidebarKeys,
  parentKeyByWorkspaceKey: ReadonlyMap<string, string>,
  nester: WorkspaceRowNester,
): DynamicGroupingResult {
  if (input.groupMode === "project") {
    return { statusGroups: [], ungroupedRows: [] };
  }
  const pinnedWorkspaceKeys = new Set(pinnedKeys.pinnedWorkspaceKeys);
  const unpinnedWorkspaces = Array.from(input.workspaceEntriesByKey.values()).filter(
    (workspace) => !pinnedWorkspaceKeys.has(workspace.workspaceKey),
  );
  const threads = splitThreadHeads(unpinnedWorkspaces, parentKeyByWorkspaceKey);
  const nestThreads = (rows: SidebarWorkspaceEntry[]): SidebarWorkspaceEntry[] =>
    parentKeyByWorkspaceKey.size === 0 ? rows : nester.nest([...rows, ...threads.childrenOf(rows)]);
  switch (input.groupMode) {
    case "status": {
      const statusGroups: StatusGroup[] = [];
      for (const group of buildStatusGroups(threads.heads, input.projectNamesByViewKey, input.t)) {
        const rows = nestThreads(group.rows);
        statusGroups.push(rows === group.rows ? group : { ...group, rows });
      }
      return { statusGroups, ungroupedRows: [] };
    }
    case "none":
      return {
        statusGroups: [],
        ungroupedRows: nestThreads(
          sortUngroupedWorkspaces(
            threads.heads,
            resolveUngroupedSortForHosts(input.workspaceSort, input.workspaceSortSupported),
            input.projectNamesByViewKey,
          ),
        ),
      };
  }
}

interface SidebarStructure {
  pinnedGroups: PinnedSidebarGroups;
  dynamic: DynamicGroupingResult;
  /** Depth and child counts of every nested row the lists above placed. */
  nester: WorkspaceRowNester;
}

/**
 * Fork: splits pins and groups the lists, then nests each subagent workspace under its parent row.
 * A pinned parent pulls its children into Pinned. Project rows nest in project mode only; pinned
 * rows nest in every mode. Runs before the shortcut model so shortcuts follow the nested order.
 */
function buildSidebarStructure(input: SidebarProjectionInput): SidebarStructure {
  const parentKeyByWorkspaceKey = input.parentKeyByWorkspaceKey ?? EMPTY_PARENT_KEYS;
  const nester = createWorkspaceRowNester(
    parentKeyByWorkspaceKey,
    input.expandedThreadKeys ?? EMPTY_EXPANDED_THREADS,
  );
  let pinnedKeys = input.pinnedKeys;
  if (parentKeyByWorkspaceKey.size > 0 && pinnedKeys.pinnedWorkspaceKeys.length > 0) {
    const visibleWorkspaceKeys = new Set<string>();
    for (const project of input.projects) {
      for (const workspace of project.workspaces) visibleWorkspaceKeys.add(workspace.workspaceKey);
    }
    for (const workspace of input.unownedWorkspaces) {
      visibleWorkspaceKeys.add(workspace.workspaceKey);
    }
    const pinnedWorkspaceKeys = inheritParentPins({
      pinnedWorkspaceKeys: pinnedKeys.pinnedWorkspaceKeys,
      visibleWorkspaceKeys,
      parentKeyByWorkspaceKey,
    });
    if (pinnedWorkspaceKeys !== pinnedKeys.pinnedWorkspaceKeys) {
      pinnedKeys = { ...pinnedKeys, pinnedWorkspaceKeys };
    }
  }
  const pinned = splitPinnedSidebarGroups({
    projects: input.projects,
    unownedWorkspaces: input.unownedWorkspaces,
    keys: pinnedKeys,
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
  });
  let pinnedGroups = pinned;
  if (parentKeyByWorkspaceKey.size > 0) {
    let unpinnedProjects = pinned.unpinnedProjects;
    let unpinnedUnownedWorkspaces = pinned.unpinnedUnownedWorkspaces;
    if (input.groupMode === "project") {
      unpinnedProjects = unpinnedProjects.map((project) => {
        const workspaces = nester.nest(project.workspaces);
        return workspaces === project.workspaces ? project : { ...project, workspaces };
      });
      unpinnedUnownedWorkspaces = nester.nest(unpinnedUnownedWorkspaces);
    }
    pinnedGroups = {
      pinnedChats: nester.nest(pinned.pinnedChats),
      unpinnedProjects,
      unpinnedUnownedWorkspaces,
    };
  }
  return {
    pinnedGroups,
    dynamic: buildDynamicGrouping(input, pinnedKeys, parentKeyByWorkspaceKey, nester),
    nester,
  };
}

function computeShortcutModel(
  input: SidebarProjectionInput,
  pinnedGroups: PinnedSidebarGroups,
  dynamic: DynamicGroupingResult,
): SidebarShortcutModel {
  const sections: SidebarShortcutSection[] = [];
  if (!input.pinnedCollapsed) {
    sections.push({ workspaces: pinnedGroups.pinnedChats });
  }
  if (!input.workspacesCollapsed) {
    switch (input.groupMode) {
      case "project": {
        if (pinnedGroups.unpinnedUnownedWorkspaces.length > 0) {
          sections.push({
            workspaces: pinnedGroups.unpinnedUnownedWorkspaces,
            collapsed: input.collapsedWorkspaceGroupKeys.has(NO_PROJECT_GROUP_KEY),
          });
        }
        for (const project of pinnedGroups.unpinnedProjects) {
          sections.push({
            workspaces: project.workspaces,
            collapsed: input.collapsedProjectKeys.has(project.viewKey),
          });
        }
        break;
      }
      case "status": {
        for (const group of dynamic.statusGroups) {
          sections.push({
            workspaces: group.rows,
            collapsed: input.collapsedWorkspaceGroupKeys.has(group.bucket),
          });
        }
        break;
      }
      case "none": {
        if (dynamic.ungroupedRows.length > 0) {
          // A headerless group has no control to collapse it; ignore stale fold keys.
          sections.push({ workspaces: dynamic.ungroupedRows, collapsed: false });
        }
        break;
      }
    }
  }
  return buildSidebarShortcutSections({ sections });
}

/**
 * Lightweight projection for hidden hardware keyboard navigation: produces the exact same
 * shortcut targets as `buildSidebarProjection` without constructing visual headers, rows,
 * or badges.
 */
export function buildSidebarShortcutsProjection(
  input: SidebarProjectionInput,
  previousShortcuts?: SidebarShortcutModel,
): {
  shortcuts: SidebarShortcutModel;
} {
  const { pinnedGroups, dynamic } = buildSidebarStructure(input);
  const shortcuts = reuseShortcuts(
    previousShortcuts,
    computeShortcutModel(input, pinnedGroups, dynamic),
  );
  return {
    shortcuts,
  };
}

function resolveWorkspacesSectionLayout({
  projectCount,
  unpinnedGroupCount,
  hasActiveFilter,
  sidebarFilterEmpty,
}: {
  projectCount: number;
  unpinnedGroupCount: number;
  hasActiveFilter: boolean;
  sidebarFilterEmpty: boolean;
}): { showHeader: boolean; showsProjectEmptyState: boolean; firstItem: "row" | "groupHeader" } {
  const showsProjectEmptyState = projectCount === 0 && unpinnedGroupCount === 0;
  return {
    showHeader:
      showsProjectEmptyState || unpinnedGroupCount > 0 || hasActiveFilter || sidebarFilterEmpty,
    showsProjectEmptyState,
    firstItem: sidebarFilterEmpty || showsProjectEmptyState ? "row" : "groupHeader",
  };
}

function aggregateCollapsedProjectStatus(
  workspaces: readonly SidebarWorkspacePlacement[],
  entriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>,
): { status: SidebarStateBucket; waiting: boolean; commandsOnly: boolean } {
  const buckets: SidebarStateBucket[] = [];
  let runningCount = 0;
  let waitingCount = 0;
  let askingCount = 0;
  let commandCount = 0;
  for (const placement of workspaces) {
    const entry = entriesByKey.get(placement.workspaceKey);
    if (entry) {
      buckets.push(entry.statusBucket);
      if (entry.statusBucket === "running") {
        runningCount += 1;
        if (entry.waitingOnJob !== null) waitingCount += 1;
      }
      if (entry.statusBucket === "needs_input") {
        askingCount += 1;
        if (entry.commandsOnly) commandCount += 1;
      }
    }
  }
  const status = aggregateSidebarStateBuckets(buckets);
  // Fork: a project whose every running chat only waits on a job shows the hourglass, and one
  // whose every asking chat wants only commands run shows the command colour.
  return {
    status,
    waiting: status === "running" && runningCount > 0 && waitingCount === runningCount,
    commandsOnly: status === "needs_input" && askingCount > 0 && commandCount === askingCount,
  };
}

export function collectVisibleKeys(
  sections: readonly SidebarSection[],
  activeSelectionKey: string | null,
): string[] {
  const keys: string[] = [];
  const visit = (section: SidebarSection) => {
    const resolved = resolveSidebarGroupVisibility(section.rows, activeSelectionKey);
    if (resolved.leading) {
      keys.push(resolved.leading.key);
    }
    for (const row of resolved.items) {
      keys.push(row.key);
    }
    for (const block of section.body) {
      if (block.kind === "sections") {
        for (const child of block.items) {
          visit(child);
        }
      }
    }
  };
  for (const section of sections) {
    visit(section);
  }
  return keys;
}

interface RowBuilders {
  fromPlacement: (
    sectionKey: string,
    placement: SidebarWorkspacePlacement,
    projectSource: "none" | "placement" | "entry",
  ) => SidebarRowPlacement | null;
  fromEntry: (sectionKey: string, entry: SidebarWorkspaceEntry) => SidebarRowPlacement;
}

function createRowBuilders(args: {
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  nester: WorkspaceRowNester;
}): RowBuilders {
  const { input, reuse, nester } = args;
  const resolveProject = (
    name: string | null,
    viewKey: string | null,
  ): { name: string; icon: string | null } | null => {
    if (!name) return null;
    return { name, icon: projectIconForViewKey(input.icons, viewKey) };
  };

  const buildRow = (
    sectionKey: string,
    entry: SidebarWorkspaceEntry,
    project: { name: string; icon: string | null } | null,
  ): SidebarRowPlacement =>
    reuseRow(reuse, sectionKey, {
      key: entry.workspaceKey,
      project,
      hostBadge: input.badges.get(entry.serverId) ?? null,
      canPin: input.pinning.has(entry.serverId),
      nestingDepth: nester.depthByWorkspaceKey.get(entry.workspaceKey) ?? 0,
      childWorkspaceCount: nester.childCountByWorkspaceKey.get(entry.workspaceKey) ?? 0,
    });

  return {
    fromPlacement: (sectionKey, placement, projectSource) => {
      const entry = input.workspaceEntriesByKey.get(placement.workspaceKey);
      if (!entry) return null;
      let project: { name: string; icon: string | null } | null = null;
      if (projectSource === "placement") {
        project = resolveProject(placement.projectName, placement.projectViewKey);
      } else if (projectSource === "entry") {
        project = resolveProject(entry.projectName, entry.projectViewKey);
      }
      return buildRow(sectionKey, entry, project);
    },
    fromEntry: (sectionKey, entry) =>
      buildRow(sectionKey, entry, resolveProject(entry.projectName, entry.projectViewKey)),
  };
}

function buildPinnedSection(args: {
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  pinnedChats: readonly SidebarWorkspacePlacement[];
  rows: RowBuilders;
}): SidebarSection | null {
  const { input, reuse, pinnedChats, rows } = args;
  const pinnedProjectSource = input.groupMode === "project" ? "placement" : "entry";
  const pinnedItems =
    input.groupMode === "project"
      ? pinnedChats
      : pinnedChats.filter((placement) => input.workspaceEntriesByKey.has(placement.workspaceKey));
  if (pinnedItems.length === 0) return null;

  const sectionKey = "section:pinned";
  const pinnedExpanded = input.expanded.has(PINNED_EXPAND_KEY);
  const sectionRows: SectionRowVisibility = partitionSidebarGroupRows({
    items: pinnedItems,
    collapsed: input.pinnedCollapsed,
    expanded: pinnedExpanded,
    policy: PINNED_VISIBILITY_POLICY,
    toRow: (item) => rows.fromPlacement(sectionKey, item, pinnedProjectSource),
    order: { kind: "pins" },
    listTestID: "sidebar-pinned-list",
    moreTestID: "sidebar-pinned-show-more",
  });

  return reuseSection(reuse, {
    key: sectionKey,
    orderKey: null,
    expandKey: PINNED_EXPAND_KEY,
    layout: "section",
    testID: "sidebar-pinned-section",
    header: {
      level: "section",
      title: input.t("sidebar.pinned.title"),
      label: input.t("sidebar.pinned.title"),
      mark: null,
      fold: { kind: "pinned" },
      collapsed: input.pinnedCollapsed,
      chevron: "afterTitle",
      ruled: false,
      showRule: true,
      displayMenu: false,
      create: null,
      menu: null,
      testID: "sidebar-pinned-section-header",
    },
    rows: sectionRows,
    body: EMPTY_BLOCKS,
  });
}

/**
 * Single exhaustive pure structural sidebar projection. Resolves grouping (Pinned, Project,
 * No project, Status, None), sorting, visibility boundaries (20 pinned / 7 + non-Done others),
 * headers, actions, and 1-9 keyboard shortcuts into one structurally shared immutable snapshot —
 * free of live row entries, active selection, and shortcut badge display state.
 */
export function buildSidebarProjection(
  input: ProjectionInput,
  previous?: SidebarProjection,
): SidebarProjection {
  const reuse = buildReuseIndex(previous);
  const { pinnedGroups, dynamic, nester } = buildSidebarStructure(input);
  const shortcuts = reuseShortcuts(
    previous?.shortcuts,
    computeShortcutModel(input, pinnedGroups, dynamic),
  );
  const rows = createRowBuilders({ input, reuse, nester });

  const sections: SidebarSection[] = [];
  const pinnedSection = buildPinnedSection({
    input,
    reuse,
    pinnedChats: pinnedGroups.pinnedChats,
    rows,
  });
  if (pinnedSection) {
    sections.push(pinnedSection);
  }
  sections.push(
    buildWorkspacesSection({
      input,
      reuse,
      pinnedGroups,
      dynamic,
      hasPinnedSection: pinnedSection !== null,
      rows,
    }),
  );

  const finalSections =
    previous && areArraysShallowEqual(previous.sections, sections) ? previous.sections : sections;
  const scrollTestID =
    input.groupMode === "project"
      ? "sidebar-project-workspace-list-scroll"
      : "sidebar-status-list-scroll";

  if (
    previous &&
    previous.sections === finalSections &&
    previous.shortcuts === shortcuts &&
    previous.scrollTestID === scrollTestID
  ) {
    return previous;
  }

  return {
    sections: finalSections,
    shortcuts,
    scrollTestID,
  };
}

function makeWorkspacesHeader(input: {
  collapsed: boolean;
  ruled: boolean;
  t: ProjectionInput["t"];
}): Header {
  return {
    level: "section",
    title: input.t("sidebar.workspaces.title"),
    label: input.t("sidebar.workspaces.title"),
    mark: null,
    fold: { kind: "workspaces" },
    collapsed: input.collapsed,
    chevron: "afterTitle",
    ruled: input.ruled,
    showRule: false,
    displayMenu: true,
    create: null,
    menu: null,
    testID: "sidebar-workspaces-section-header",
  };
}

function buildCollapsedWorkspacesSection(args: {
  reuse: ProjectionReuseIndex;
  hasPinnedSection: boolean;
  hiddenItems: readonly SidebarRowPlacement[];
  t: ProjectionInput["t"];
}): SidebarSection {
  return reuseSection(args.reuse, {
    key: "section:workspaces",
    orderKey: null,
    expandKey: null,
    layout: "section",
    header: makeWorkspacesHeader({
      collapsed: true,
      ruled: args.hasPinnedSection,
      t: args.t,
    }),
    rows: {
      kind: "collapsed",
      hiddenItems: args.hiddenItems.length > 0 ? args.hiddenItems : EMPTY_ROWS,
    },
    body: EMPTY_BLOCKS,
  });
}

function buildFilterEmptyWorkspacesSection(args: {
  reuse: ProjectionReuseIndex;
  hasPinnedSection: boolean;
  t: ProjectionInput["t"];
}): SidebarSection {
  return reuseSection(args.reuse, {
    key: "section:workspaces",
    orderKey: null,
    expandKey: null,
    layout: "section",
    header: makeWorkspacesHeader({ collapsed: false, ruled: args.hasPinnedSection, t: args.t }),
    rows: null,
    body: [{ kind: "empty", view: "clearFilters" }],
    bodySpacing: { first: "row" },
  });
}

function buildProjectWorkspacesSection(args: {
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  pinnedGroups: PinnedSidebarGroups;
  hasPinnedSection: boolean;
  rows: RowBuilders;
}): SidebarSection {
  const { input, reuse, pinnedGroups, hasPinnedSection, rows } = args;
  const { unpinnedProjects, unpinnedUnownedWorkspaces } = pinnedGroups;
  // Fork: the quiet "More" row counts as a group, so folding every project away keeps the list.
  const quietGroupCount = input.quietFold && input.quietFold.count > 0 ? 1 : 0;
  const layout = resolveWorkspacesSectionLayout({
    projectCount: input.projects.length + quietGroupCount,
    unpinnedGroupCount:
      unpinnedProjects.length + (unpinnedUnownedWorkspaces.length > 0 ? 1 : 0) + quietGroupCount,
    hasActiveFilter: input.hasActiveFilter,
    sidebarFilterEmpty: input.sidebarFilterEmpty,
  });

  if (layout.showHeader && input.workspacesCollapsed) {
    const hiddenItems: SidebarRowPlacement[] = [];
    for (const placement of unpinnedUnownedWorkspaces) {
      const row = rows.fromPlacement("section:workspaces", placement, "placement");
      if (row) hiddenItems.push(row);
    }
    for (const project of unpinnedProjects) {
      for (const placement of project.workspaces) {
        const row = rows.fromPlacement("section:workspaces", placement, "placement");
        if (row) hiddenItems.push(row);
      }
    }
    return buildCollapsedWorkspacesSection({ reuse, hasPinnedSection, hiddenItems, t: input.t });
  }

  let body: readonly Block[];
  if (input.sidebarFilterEmpty) {
    body = [{ kind: "empty", view: "clearFilters" }];
  } else if (layout.showsProjectEmptyState) {
    body = [{ kind: "empty", view: input.isInitialLoad ? "loading" : "addOrImport" }];
  } else {
    body = buildProjectModeBody({
      input,
      reuse,
      unpinnedProjects,
      unpinnedUnownedWorkspaces,
      makeRowFromPlacement: rows.fromPlacement,
    });
  }

  return reuseSection(reuse, {
    key: "section:workspaces",
    orderKey: null,
    expandKey: null,
    layout: "section",
    header: layout.showHeader
      ? makeWorkspacesHeader({ collapsed: false, ruled: hasPinnedSection, t: input.t })
      : null,
    rows: null,
    body,
    bodySpacing: layout.showHeader ? { first: layout.firstItem } : undefined,
  });
}

function buildStatusWorkspacesSection(args: {
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  dynamic: DynamicGroupingResult;
  hasPinnedSection: boolean;
  rows: RowBuilders;
}): SidebarSection {
  const { input, reuse, dynamic, hasPinnedSection, rows } = args;
  if (input.workspacesCollapsed) {
    const hiddenItems = dynamic.statusGroups.flatMap((group) =>
      group.rows.map((entry) => rows.fromEntry("section:workspaces", entry)),
    );
    return buildCollapsedWorkspacesSection({ reuse, hasPinnedSection, hiddenItems, t: input.t });
  }
  if (input.sidebarFilterEmpty) {
    return buildFilterEmptyWorkspacesSection({ reuse, hasPinnedSection, t: input.t });
  }
  const statusSections = dynamic.statusGroups.map((group) =>
    buildStatusGroupSection({
      group,
      input,
      reuse,
      makeRowFromEntry: rows.fromEntry,
    }),
  );
  let body: readonly Block[];
  if (statusSections.length > 0) {
    body = [statusReorderHint(input), { kind: "sections", items: statusSections, order: null }];
  } else if (input.isInitialLoad) {
    body = [{ kind: "empty", view: "loading" }];
  } else {
    body = EMPTY_BLOCKS;
  }
  return reuseSection(reuse, {
    key: "section:workspaces",
    orderKey: null,
    expandKey: null,
    layout: "section",
    header: makeWorkspacesHeader({ collapsed: false, ruled: hasPinnedSection, t: input.t }),
    rows: null,
    body,
    bodySpacing: { first: statusSections.length > 0 ? "groupHeader" : "row" },
  });
}

function buildFlatWorkspacesSection(args: {
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  dynamic: DynamicGroupingResult;
  hasPinnedSection: boolean;
  rows: RowBuilders;
}): SidebarSection {
  const { input, reuse, dynamic, hasPinnedSection, rows } = args;
  if (input.workspacesCollapsed) {
    const hiddenItems = dynamic.ungroupedRows.map((entry) =>
      rows.fromEntry("section:workspaces", entry),
    );
    return buildCollapsedWorkspacesSection({ reuse, hasPinnedSection, hiddenItems, t: input.t });
  }
  if (input.sidebarFilterEmpty) {
    return buildFilterEmptyWorkspacesSection({ reuse, hasPinnedSection, t: input.t });
  }
  const flatSection =
    dynamic.ungroupedRows.length > 0
      ? buildFlatUngroupedSection({
          rows: dynamic.ungroupedRows,
          input,
          reuse,
          makeRowFromEntry: rows.fromEntry,
        })
      : null;

  let body: readonly Block[];
  if (flatSection) {
    body = [statusReorderHint(input), { kind: "sections", items: [flatSection], order: null }];
  } else if (input.isInitialLoad) {
    body = [{ kind: "empty", view: "loading" }];
  } else {
    body = EMPTY_BLOCKS;
  }

  return reuseSection(reuse, {
    key: "section:workspaces",
    orderKey: null,
    expandKey: null,
    layout: "section",
    header: makeWorkspacesHeader({ collapsed: false, ruled: hasPinnedSection, t: input.t }),
    rows: null,
    body,
    bodySpacing: { first: "row" },
  });
}

/** Fork: rows reorder only grouped by project; the status and flat lists say so above the rows. */
function statusReorderHint(input: ProjectionInput): Block {
  return {
    kind: "hint",
    text: input.t("sidebar.workspace.statusReorderHint"),
    testID: "sidebar-status-reorder-hint",
  };
}

function buildWorkspacesSection(args: {
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  pinnedGroups: PinnedSidebarGroups;
  dynamic: DynamicGroupingResult;
  hasPinnedSection: boolean;
  rows: RowBuilders;
}): SidebarSection {
  switch (args.input.groupMode) {
    case "project":
      return buildProjectWorkspacesSection(args);
    case "status":
      return buildStatusWorkspacesSection(args);
    case "none":
      return buildFlatWorkspacesSection(args);
  }
}

function buildProjectModeBody(args: {
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  unpinnedProjects: SidebarProjectEntry[];
  unpinnedUnownedWorkspaces: SidebarWorkspacePlacement[];
  makeRowFromPlacement: (
    sectionKey: string,
    placement: SidebarWorkspacePlacement,
    projectSource: "none" | "placement" | "entry",
  ) => SidebarRowPlacement | null;
}): readonly Block[] {
  const { input, reuse, unpinnedProjects, unpinnedUnownedWorkspaces, makeRowFromPlacement } = args;
  const blocks: Block[] = [];
  const workspacePolicy = createWorkspaceVisibilityPolicy<SidebarWorkspacePlacement>(
    input.workspaceEntriesByKey,
    input.lastOpenKeys,
  );

  const supportsMultiplicityByServerId = new Map<string, boolean>();
  const supportsNoProjectByServerId = new Map<string, boolean>();
  for (const [serverId, caps] of input.capabilities) {
    supportsMultiplicityByServerId.set(serverId, caps.workspaceMultiplicity);
    supportsNoProjectByServerId.set(serverId, caps.projectlessWorkspaces);
  }

  // Optional fixed No project section above draggable projects.
  if (unpinnedUnownedWorkspaces.length > 0) {
    const noProjectKey = `group:${NO_PROJECT_GROUP_KEY}`;
    const noProjectCollapsed = input.collapsedWorkspaceGroupKeys.has(NO_PROJECT_GROUP_KEY);
    const noProjectExpanded = input.expanded.has(NO_PROJECT_GROUP_KEY);
    const noProjectRows = partitionSidebarGroupRows({
      items: unpinnedUnownedWorkspaces,
      collapsed: noProjectCollapsed,
      expanded: noProjectExpanded,
      policy: workspacePolicy,
      toRow: (item) => makeRowFromPlacement(noProjectKey, item, "none"),
      order: null,
      listTestID: "sidebar-workspace-list-no-project",
      moreTestID: "sidebar-no-project-show-more",
      leadingListTestID: "sidebar-workspace-list-no-project",
    });

    const groupServerIds = [...new Set(unpinnedUnownedWorkspaces.map((w) => w.serverId))];
    const serverIds = [...new Set([...groupServerIds, ...(input.allServerIds ?? [])])];
    const connectionStatusByServerId = new Map<string, HostRuntimeConnectionStatus>();
    for (const serverId of serverIds) {
      connectionStatusByServerId.set(
        serverId,
        input.connected.has(serverId) ? "online" : "offline",
      );
    }
    const fallbackServerId = resolveNoProjectNewWorkspaceServerId({
      activeServerId: null,
      groupServerIds,
      serverIds,
      connectionStatusByServerId,
      supportsNoProjectByServerId,
    });
    const connectedCapableServerIds = serverIds.filter(
      (serverId) =>
        input.connected.has(serverId) && supportsNoProjectByServerId.get(serverId) === true,
    );

    const noProjectSection = reuseSection(reuse, {
      key: noProjectKey,
      orderKey: null,
      expandKey: NO_PROJECT_GROUP_KEY,
      layout: "group",
      testID: "sidebar-no-project-group",
      accessibilityLabel: input.t("sidebar.noProject.title"),
      header: {
        level: "group",
        title: input.t("sidebar.noProject.title"),
        label: input.t("sidebar.noProject.title"),
        mark: { kind: "folder" },
        fold: { kind: "group", key: NO_PROJECT_GROUP_KEY },
        collapsed: noProjectCollapsed,
        chevron: "adaptive",
        displayMenu: false,
        create: fallbackServerId
          ? {
              kind: "noProject",
              fallbackServerId,
              connectedCapableServerIds,
              testID: "sidebar-no-project-new-workspace",
            }
          : null,
        menu: null,
        testID: "sidebar-no-project-group-header",
      },
      rows: noProjectRows.kind === "all" && noProjectRows.items.length === 0 ? null : noProjectRows,
      body: EMPTY_BLOCKS,
    });
    blocks.push({ kind: "sections", items: [noProjectSection], order: null });
  }

  // Draggable sibling project sections.
  const projectSections: SidebarSection[] = unpinnedProjects.map((project) => {
    const projectKey = `project:${project.viewKey}`;
    const collapsed = input.collapsedProjectKeys.has(project.viewKey);
    const projectExpanded = input.expanded.has(project.viewKey);
    const capableHosts = resolveCapableProjectHosts(project, supportsMultiplicityByServerId);
    const fallbackHost = capableHosts[0];
    const createTarget: Extract<CreateTarget, { kind: "inProject" }> | null = fallbackHost
      ? {
          kind: "inProject",
          fallbackHost,
          connectedHosts: capableHosts.filter((host) => input.connected.has(host.serverId)),
          displayName: project.projectName,
          testID: `sidebar-project-new-worktree-${project.viewKey}`,
          ghostTestID: `sidebar-project-new-workspace-row-${project.viewKey}`,
        }
      : null;

    let projectRows: SectionRowVisibility | null = null;
    let body: readonly Block[] = EMPTY_BLOCKS;
    if (collapsed) {
      projectRows = partitionSidebarGroupRows({
        items: project.workspaces,
        collapsed: true,
        expanded: false,
        policy: workspacePolicy,
        toRow: (item) => makeRowFromPlacement(projectKey, item, "none"),
        order: null,
        listTestID: `sidebar-workspace-list-${project.viewKey}`,
        moreTestID: `sidebar-project-show-more-${project.viewKey}`,
        leadingListTestID: `sidebar-workspace-list-${project.viewKey}`,
      });
    } else if (project.workspaces.length > 0) {
      projectRows = partitionSidebarGroupRows({
        items: project.workspaces,
        collapsed: false,
        expanded: projectExpanded,
        policy: workspacePolicy,
        toRow: (item) => makeRowFromPlacement(projectKey, item, "none"),
        // Fork: rows drag under every sort; a drag under another sort switches it to Manual.
        order: { kind: "workspaces", viewKey: project.viewKey },
        listTestID: `sidebar-workspace-list-${project.viewKey}`,
        moreTestID: `sidebar-project-show-more-${project.viewKey}`,
      });
    } else if (createTarget) {
      body = [{ kind: "create", target: createTarget }];
    }

    const aggregateStatus = collapsed
      ? aggregateCollapsedProjectStatus(project.workspaces, input.workspaceEntriesByKey)
      : null;
    const titleHint = input.projectNameHints?.get(project.viewKey) ?? null;
    const label = formatProjectNameWithHint(project.projectName, titleHint);

    return reuseSection(reuse, {
      key: projectKey,
      orderKey: project.viewKey,
      expandKey: project.viewKey,
      layout: "group",
      accessibilityLabel: label,
      header: {
        level: "group",
        title: project.projectName,
        titleHint,
        label,
        mark: {
          kind: "icon",
          viewKey: project.viewKey,
          uri: projectIconForViewKey(input.icons, project.viewKey),
          status: aggregateStatus?.status ?? null,
          waiting: aggregateStatus?.waiting ?? false,
          commandsOnly: aggregateStatus?.commandsOnly ?? false,
        },
        fold: { kind: "project", viewKey: project.viewKey },
        collapsed,
        chevron: "adaptive",
        displayMenu: false,
        create: createTarget,
        menu: {
          viewKey: project.viewKey,
          hosts: project.hosts,
          projectName: project.projectName,
        },
        testID: `sidebar-project-row-${project.viewKey}`,
        inlineChevronTestID: `sidebar-project-chevron-${project.viewKey}`,
      },
      rows: projectRows,
      body,
    });
  });

  blocks.push({
    kind: "sections",
    items: projectSections.length > 0 ? projectSections : EMPTY_SECTIONS,
    order: { kind: "projects" },
    testID: "sidebar-project-list",
  });
  if (input.quietFold && input.quietFold.count > 0) {
    blocks.push({ kind: "quietFold", count: input.quietFold.count, open: input.quietFold.open });
  }

  return blocks;
}

function buildStatusGroupSection(args: {
  group: StatusGroup;
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  makeRowFromEntry: (sectionKey: string, entry: SidebarWorkspaceEntry) => SidebarRowPlacement;
}): SidebarSection {
  const { group, input, reuse, makeRowFromEntry } = args;
  const sectionKey = `status:${group.bucket}`;
  const collapsed = input.collapsedWorkspaceGroupKeys.has(group.bucket);
  const groupExpanded = input.expanded.has(group.bucket);
  // A subagent's workspace stays under its parent whatever its own status, so not every row asks.
  const asking = group.rows.filter((entry) => entry.statusBucket === "needs_input");
  const sectionRows: SectionRowVisibility = partitionSidebarGroupRows({
    items: group.rows,
    collapsed,
    expanded: groupExpanded,
    policy: createWorkspaceVisibilityPolicy(input.workspaceEntriesByKey, input.lastOpenKeys),
    toRow: (entry) => makeRowFromEntry(sectionKey, entry),
    order: null,
    listTestID: `sidebar-status-group-rows-${group.bucket}`,
    moreTestID: `sidebar-status-group-show-more-${group.bucket}`,
    leadingListTestID: `sidebar-status-group-rows-${group.bucket}`,
  });

  return reuseSection(reuse, {
    key: sectionKey,
    orderKey: null,
    expandKey: group.bucket,
    layout: "group",
    header: {
      level: "group",
      title: group.label,
      label: input.t("sidebar.statusGroupAccessibility", { label: group.label }),
      mark: {
        kind: "bucket",
        bucket: group.bucket,
        commandsOnly:
          group.bucket === "needs_input" && asking.every((entry) => entry.commandsOnly === true),
      },
      fold: { kind: "group", key: group.bucket },
      collapsed,
      chevron: "trailing",
      displayMenu: false,
      create: null,
      menu: null,
      testID: `sidebar-status-group-${group.bucket}`,
    },
    rows: sectionRows,
    body: EMPTY_BLOCKS,
  });
}

function buildFlatUngroupedSection(args: {
  rows: SidebarWorkspaceEntry[];
  input: ProjectionInput;
  reuse: ProjectionReuseIndex;
  makeRowFromEntry: (sectionKey: string, entry: SidebarWorkspaceEntry) => SidebarRowPlacement;
}): SidebarSection {
  const { rows, input, reuse, makeRowFromEntry } = args;
  const sectionKey = `flat:${UNGROUPED_GROUP_KEY}`;
  const groupExpanded = input.expanded.has(UNGROUPED_GROUP_KEY);
  // Headerless group ignores any stale fold entry for "all".
  const sectionRows: SectionRowVisibility = partitionSidebarGroupRows({
    items: rows,
    collapsed: false,
    expanded: groupExpanded,
    policy: createWorkspaceVisibilityPolicy(input.workspaceEntriesByKey, input.lastOpenKeys),
    toRow: (entry) => makeRowFromEntry(sectionKey, entry),
    order: null,
    listTestID: `sidebar-status-group-rows-${UNGROUPED_GROUP_KEY}`,
    moreTestID: `sidebar-status-group-show-more-${UNGROUPED_GROUP_KEY}`,
  });

  return reuseSection(reuse, {
    key: sectionKey,
    orderKey: null,
    expandKey: UNGROUPED_GROUP_KEY,
    layout: "group",
    header: null,
    rows: sectionRows,
    body: EMPTY_BLOCKS,
  });
}
