import { useTranslation } from "react-i18next";
import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  useQuietProjectKeys,
  useSidebarWorkspacesList,
  type SidebarProjectEntry,
  type SidebarWorkspaceEntry,
  type SidebarWorkspacePlacement,
  type SidebarWorkspacesListResult,
} from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarWorkspaceEntries } from "@/hooks/use-sidebar-workspace-entries";
import { usePinnedSidebarKeys, type PinnedSidebarGroups } from "@/hooks/use-sidebar-pins";
import { useSidebarWorkspaceParents } from "@/hooks/use-sidebar-workspace-parents";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import {
  hasActiveSidebarLabelFilter,
  useSidebarViewStore,
  type SidebarGroupMode,
} from "@/stores/sidebar-view-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import type { SidebarShortcutModel } from "@/utils/sidebar-shortcuts";
import {
  buildSidebarShortcutModel,
  buildSidebarStructuralProjection,
  buildSidebarWorkspaceGroups,
  mergeSidebarNesting,
} from "./sidebar-projection";
import { createWorkspaceRowNester } from "./workspace-nesting";
import { usePublishProjectOrderKeys } from "./project-order";
import type { SidebarProjectIconTarget } from "@/utils/sidebar-project-row-model";
import { buildProjectNameHints } from "@/utils/project-display-name";
import { filterWorkspacesByLabels, type SidebarWorkspaceGroup } from "./sidebar-labels";
import { filterWorkspacesByProjects, resolveActiveProjectFilters } from "./sidebar-project-filter";
import { sortProjectsByUrgency } from "./urgent-sort";
import { resolveQuietKeep, splitQuietProjects } from "./quiet-projects";
import { useSidebarQuietFoldStore } from "@/stores/sidebar-quiet-fold-store";
import { useLastWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import {
  hasAuthoritativeWorkspaceLabelCatalog,
  useWorkspaceLabelProjection,
} from "@/workspace-labels";

const EMPTY_WORKSPACE_ENTRIES: ReadonlyMap<string, SidebarWorkspaceEntry> = new Map();
const EMPTY_PLACEMENTS: SidebarWorkspacePlacement[] = [];
const useIsomorphicLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

export interface SidebarEntriesStore {
  getSnapshot: () => ReadonlyMap<string, SidebarWorkspaceEntry>;
  getEntry: (workspaceKey: string) => SidebarWorkspaceEntry | undefined;
  subscribeKeys: (keys: readonly string[], listener: () => void) => () => void;
  subscribeAll: (listener: () => void) => () => void;
}

class SidebarEntriesStoreController implements SidebarEntriesStore {
  private snapshot: ReadonlyMap<string, SidebarWorkspaceEntry>;
  private readonly allListeners = new Set<() => void>();
  private readonly keyListeners = new Map<string, Set<() => void>>();

  constructor(initialSnapshot: ReadonlyMap<string, SidebarWorkspaceEntry>) {
    this.snapshot = initialSnapshot;
  }

  getSnapshot = () => this.snapshot;

  getEntry = (workspaceKey: string) => this.snapshot.get(workspaceKey);

  subscribeAll = (listener: () => void) => {
    this.allListeners.add(listener);
    return () => {
      this.allListeners.delete(listener);
    };
  };

  subscribeKeys = (keys: readonly string[], listener: () => void) => {
    for (const key of keys) {
      let listeners = this.keyListeners.get(key);
      if (!listeners) {
        listeners = new Set();
        this.keyListeners.set(key, listeners);
      }
      listeners.add(listener);
    }
    return () => {
      for (const key of keys) {
        const listeners = this.keyListeners.get(key);
        if (!listeners) continue;
        listeners.delete(listener);
        if (listeners.size === 0) {
          this.keyListeners.delete(key);
        }
      }
    };
  };

  publish(nextSnapshot: ReadonlyMap<string, SidebarWorkspaceEntry>): void {
    const prevSnapshot = this.snapshot;
    if (prevSnapshot === nextSnapshot) return;
    this.snapshot = nextSnapshot;

    for (const listener of this.allListeners) {
      listener();
    }

    if (this.keyListeners.size === 0) return;
    const notified = new Set<() => void>();
    for (const [key, listeners] of this.keyListeners) {
      if (prevSnapshot.get(key) === nextSnapshot.get(key)) continue;
      for (const listener of listeners) {
        if (!notified.has(listener)) {
          notified.add(listener);
          listener();
        }
      }
    }
  }
}

function areStringSetsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const key of left) {
    if (!right.has(key)) return false;
  }
  return true;
}

export interface SidebarDisplayModel {
  /**
   * Every project the sidebar could show, before any filter narrows it.
   *
   * `projects` is the FILTERED list. A surface that offers a filter picker must read this one, or
   * narrowing the filter deletes the rows that would undo it.
   */
  allProjects: SidebarProjectEntry[];
  /** The project filter as it is actually being applied — see `resolveActiveProjectFilters`. */
  resolvedProjectFilters: readonly string[];
  workspaceSortSupported: boolean;
  /**
   * Fork: `allProjects` split for the rail and chip row: `quiet` holds projects folded into "More"
   * (no chat activity for 3 days, nothing waiting on you). Digit jumps count `active` first.
   */
  stripProjects: { active: SidebarProjectEntry[]; quiet: SidebarProjectEntry[] };
  /** Fork: how many projects the project list folded away. Zero while a project filter applies. */
  listQuietCount: number;
  /** Fork: the folder hint of each project whose name another project shares ("repo1 · a"). */
  projectNameHints: ReadonlyMap<string, string>;
}

export interface SidebarListModel extends SidebarWorkspacesListResult {
  entriesStore: SidebarEntriesStore;
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  allProjects: SidebarProjectEntry[];
  resolvedProjectFilters: readonly string[];
  hasProjectsBeforeFilter: boolean;
  groupMode: SidebarGroupMode;
  workspaceGroups: SidebarWorkspaceGroup[];
  projectIconTargets: SidebarProjectIconTarget[];
  pinnedGroups: PinnedSidebarGroups;
  collapsedProjectKeys: ReadonlySet<string>;
  toggleProjectCollapsed: (projectViewKey: string) => void;
  shortcutModel: SidebarShortcutModel;
  /** Fork: indent level of each subagent workspace row nested under its parent. */
  nestingDepthByWorkspaceKey: ReadonlyMap<string, number>;
}

interface SidebarModel {
  shortcutModel: SidebarShortcutModel;
}

const SidebarModelContext = createContext<SidebarModel | null>(null);
const SidebarDisplayModelContext = createContext<SidebarDisplayModel | null>(null);
const SidebarListModelContext = createContext<SidebarListModel | null>(null);
/**
 * Fork: every hydrated row, before any filter: what "waiting on you in any project" reads. Its own
 * context because it changes on every status update, which the other models must not.
 */
const SidebarAllWorkspaceEntriesContext =
  createContext<ReadonlyMap<string, SidebarWorkspaceEntry>>(EMPTY_WORKSPACE_ENTRIES);

export function SidebarModelProvider({
  active,
  keyboardNavigationActive = false,
  children,
}: {
  active?: boolean;
  keyboardNavigationActive?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const modelActive = active !== false || keyboardNavigationActive;
  const list = useSidebarWorkspacesList({ enabled: modelActive });
  const showBackground = useSidebarViewStore((state) => state.showBackground);
  const groupMode = useSidebarViewStore((state) => state.groupMode);
  const workspaceSort = useSidebarViewStore((state) => state.workspaceSort);
  const labelFilter = useSidebarViewStore((state) => state.labelFilter);
  const projectFilters = useSidebarViewStore((state) => state.projectFilters);
  const reconcileLabelFilter = useSidebarViewStore((state) => state.reconcileLabelFilter);
  const { hosts: labelHosts } = useWorkspaceLabelProjection();
  const collapsedProjectKeys = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedProjectKeys,
  );
  const collapsedWorkspaceGroupKeys = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedWorkspaceGroupKeys,
  );
  const pinnedCollapsed = useSidebarCollapsedSectionsStore((state) => state.collapsedPinned);
  const expandedThreadKeys = useSidebarCollapsedSectionsStore((state) => state.expandedThreadKeys);
  const workspacesCollapsed = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedWorkspaces,
  );
  const pinnedWorkspaceOrder = useSidebarOrderStore((state) => state.pinnedWorkspaceOrder);
  const toggleProjectCollapsed = useSidebarCollapsedSectionsStore(
    (state) => state.toggleProjectCollapsed,
  );
  const availableLabelNames = useMemo(
    () => labelHosts.flatMap((host) => host.labels.map((label) => label.name)),
    [labelHosts],
  );
  const hasAuthoritativeLabelCatalog = hasAuthoritativeWorkspaceLabelCatalog(labelHosts);
  useEffect(() => {
    if (!hasAuthoritativeLabelCatalog) return;
    reconcileLabelFilter(availableLabelNames);
  }, [availableLabelNames, hasAuthoritativeLabelCatalog, reconcileLabelFilter]);
  const hasActiveLabelFilter = hasActiveSidebarLabelFilter(labelFilter);
  const resolvedProjectFilters = useMemo(
    () =>
      resolveActiveProjectFilters(
        projectFilters,
        new Set(list.projects.map((project) => project.viewKey)),
      ),
    [projectFilters, list.projects],
  );
  const hasActiveProjectFilter = resolvedProjectFilters.length > 0;
  // The project filter is deliberately absent from this gate. It reads `projectViewKey`, which
  // lives on the project and the placement, so it can narrow the project list without hydrating
  // anything; the label filter reads `labels`, which only exists on an entry. Hydration opens a
  // live session-store subscription over every workspace on every visible host, so widening this
  // for a filter that does not need it costs a retained-but-inactive sidebar real work.
  // Hardware keyboard navigation needs the same filtered targets while the sidebar is hidden.
  const needsWorkspaceEntries = groupMode !== "project" || hasActiveLabelFilter;
  const workspaceEntriesByKey = useSidebarWorkspaceEntries(
    list.workspacePlacements,
    modelActive || needsWorkspaceEntries,
  );
  // Background and label filters decide which workspaces show at all; the project filter only
  // narrows the list. The strip lists every project the display filters leave, so the project
  // filter can never hide the chip you would tap to clear it.
  const displayWorkspaceEntries = useMemo(
    () =>
      filterWorkspacesByLabels({
        workspaces: [...workspaceEntriesByKey.values()].filter(
          (workspace) => showBackground || !workspace.background,
        ),
        ...labelFilter,
      }),
    [showBackground, labelFilter, workspaceEntriesByKey],
  );
  const filteredWorkspaceEntriesByKey = useMemo(() => {
    const filtered = filterWorkspacesByProjects({
      workspaces: displayWorkspaceEntries,
      projectFilters: resolvedProjectFilters,
    });
    return new Map(filtered.map((workspace) => [workspace.workspaceKey, workspace]));
  }, [displayWorkspaceEntries, resolvedProjectFilters]);
  // Status updates rebuild the entries but rarely the key set; keeping the previous set keeps
  // `displayProjects` (and every model built on it) the same object.
  const displayWorkspaceKeysRef = useRef<ReadonlySet<string>>(new Set());
  const displayWorkspaceKeys = useMemo(() => {
    const next = new Set(displayWorkspaceEntries.map((workspace) => workspace.workspaceKey));
    if (!areStringSetsEqual(displayWorkspaceKeysRef.current, next)) {
      displayWorkspaceKeysRef.current = next;
    }
    return displayWorkspaceKeysRef.current;
  }, [displayWorkspaceEntries]);
  // The two filters prune differently on purpose. The project filter is a membership test on the
  // project itself, so a project you filtered TO survives even with no workspaces — it still owns
  // a header row you can create your first workspace under. The label filter can only ask about
  // workspaces, so a project it empties has nothing left to show.
  const displayProjects = useMemo(() => {
    if (!hasActiveLabelFilter && showBackground) return list.projects;
    return list.projects.flatMap((project) => {
      const workspaces = project.workspaces.filter((workspace) =>
        displayWorkspaceKeys.has(workspace.workspaceKey),
      );
      return workspaces.length > 0 || (!hasActiveLabelFilter && project.workspaces.length === 0)
        ? [workspaces.length === project.workspaces.length ? project : { ...project, workspaces }]
        : [];
    });
  }, [showBackground, hasActiveLabelFilter, list.projects, displayWorkspaceKeys]);
  const filteredProjects = useMemo(() => {
    if (!hasActiveProjectFilter) return displayProjects;
    const included = new Set(resolvedProjectFilters);
    return displayProjects.filter((project) => included.has(project.viewKey));
  }, [displayProjects, hasActiveProjectFilter, resolvedProjectFilters]);
  // Urgent first reorders by live status, which only the hydrated entries carry.
  const sortsByUrgency = workspaceSort === "urgent" && groupMode === "project";
  const urgencyEntries = sortsByUrgency ? filteredWorkspaceEntriesByKey : EMPTY_WORKSPACE_ENTRIES;
  const orderedProjects = useMemo(
    () =>
      sortsByUrgency ? sortProjectsByUrgency(filteredProjects, urgencyEntries) : filteredProjects,
    [filteredProjects, sortsByUrgency, urgencyEntries],
  );
  // A project filter names projects, and a workspace with no project is in none of them.
  const filteredUnownedWorkspaces = useMemo(() => {
    if (hasActiveProjectFilter) {
      return EMPTY_PLACEMENTS;
    }
    if (!hasActiveLabelFilter && showBackground) {
      return list.unownedWorkspaces;
    }
    const workspaces = list.unownedWorkspaces.filter((workspace) =>
      displayWorkspaceKeys.has(workspace.workspaceKey),
    );
    return workspaces.length === list.unownedWorkspaces.length
      ? list.unownedWorkspaces
      : workspaces;
  }, [
    hasActiveLabelFilter,
    hasActiveProjectFilter,
    list.unownedWorkspaces,
    showBackground,
    displayWorkspaceKeys,
  ]);
  const pinnable = useMemo(
    () => ({ projects: orderedProjects, unownedWorkspaces: filteredUnownedWorkspaces }),
    [orderedProjects, filteredUnownedWorkspaces],
  );
  const pinnedKeys = usePinnedSidebarKeys(pinnable, { enabled: modelActive });
  const openWorkspace = useLastWorkspaceSelection();
  const quietKeep = useMemo(
    () =>
      resolveQuietKeep({
        projects: list.projects,
        workspaceKeys: openWorkspace
          ? [
              ...pinnedKeys.pinnedWorkspaceKeys,
              `${openWorkspace.serverId}:${openWorkspace.workspaceId}`,
            ]
          : pinnedKeys.pinnedWorkspaceKeys,
        projectKeys: resolvedProjectFilters,
      }),
    [list.projects, openWorkspace, pinnedKeys.pinnedWorkspaceKeys, resolvedProjectFilters],
  );
  // Both the strip and the list fold from the projects the display filters leave, so "More · N
  // quiet" counts the same projects in both places and never offers a chip whose list is empty.
  const quietProjectKeys = useQuietProjectKeys({ projects: displayProjects, keep: quietKeep });
  const stripProjects = useMemo(
    () => splitQuietProjects(displayProjects, quietProjectKeys),
    [displayProjects, quietProjectKeys],
  );
  const quietOpen = useSidebarQuietFoldStore((state) => state.open);
  // The list folds only while it shows every project: a filter is an explicit pick.
  const listFold = useMemo(() => {
    if (groupMode !== "project" || hasActiveProjectFilter) {
      return { projects: orderedProjects, quietCount: 0 };
    }
    const split = splitQuietProjects(orderedProjects, quietProjectKeys);
    if (split.quiet.length === 0) return { projects: orderedProjects, quietCount: 0 };
    return {
      projects: quietOpen ? [...split.active, ...split.quiet] : split.active,
      quietCount: split.quiet.length,
    };
  }, [groupMode, hasActiveProjectFilter, orderedProjects, quietOpen, quietProjectKeys]);
  const serverIds = useMemo(
    () => Array.from(new Set(list.workspacePlacements.map((workspace) => workspace.serverId))),
    [list.workspacePlacements],
  );
  const parentKeyByWorkspaceKey = useSidebarWorkspaceParents(serverIds);
  const structuralProjection = useMemo(
    () =>
      buildSidebarStructuralProjection({
        projects: listFold.projects,
        unownedWorkspaces: filteredUnownedWorkspaces,
        pinnedKeys,
        pinnedWorkspaceOrder,
        groupMode,
        parentKeyByWorkspaceKey,
        expandedThreadKeys,
      }),
    [
      expandedThreadKeys,
      filteredUnownedWorkspaces,
      groupMode,
      listFold.projects,
      parentKeyByWorkspaceKey,
      pinnedKeys,
      pinnedWorkspaceOrder,
    ],
  );
  // Project mode renders rows from structural placements and reads entries per block/row, so
  // status updates must not rebuild workspaceGroups or shortcutModel in project mode.
  const dynamicEntriesByKey =
    groupMode === "project" ? EMPTY_WORKSPACE_ENTRIES : filteredWorkspaceEntriesByKey;
  const groupProjection = useMemo(() => {
    const nester = createWorkspaceRowNester(parentKeyByWorkspaceKey, expandedThreadKeys);
    const workspaceGroups = buildSidebarWorkspaceGroups({
      groupMode,
      pinnedKeys: structuralProjection.pinnedKeys,
      workspaceEntriesByKey: dynamicEntriesByKey,
      projectNamesByViewKey: list.projectNamesByViewKey,
      workspaceSort,
      workspaceSortSupported: list.workspaceSortSupported,
      t,
      parentKeyByWorkspaceKey,
      nester,
    });
    return {
      workspaceGroups,
      nesting: mergeSidebarNesting(structuralProjection, {
        nestingDepthByWorkspaceKey: nester.depthByWorkspaceKey,
        childWorkspaceCountByWorkspaceKey: nester.childCountByWorkspaceKey,
      }),
    };
  }, [
    dynamicEntriesByKey,
    expandedThreadKeys,
    groupMode,
    list.projectNamesByViewKey,
    list.workspaceSortSupported,
    parentKeyByWorkspaceKey,
    structuralProjection,
    t,
    workspaceSort,
  ]);
  const { workspaceGroups } = groupProjection;
  const childWorkspaceCounts = useStableCountMap(
    groupProjection.nesting.childWorkspaceCountByWorkspaceKey,
  );
  const nestingDepthByWorkspaceKey = useStableCountMap(
    groupProjection.nesting.nestingDepthByWorkspaceKey,
  );
  const shortcutModel = useMemo(
    () =>
      buildSidebarShortcutModel({
        groupMode,
        pinnedGroups: structuralProjection.pinnedGroups,
        workspaceGroups,
        pinnedCollapsed,
        workspacesCollapsed,
        collapsedProjectKeys,
        collapsedWorkspaceGroupKeys,
      }),
    [
      collapsedProjectKeys,
      collapsedWorkspaceGroupKeys,
      groupMode,
      pinnedCollapsed,
      structuralProjection.pinnedGroups,
      workspaceGroups,
      workspacesCollapsed,
    ],
  );
  usePublishProjectOrderKeys(list.projects);
  const entriesStoreRef = useRef<SidebarEntriesStoreController | null>(null);
  if (!entriesStoreRef.current) {
    entriesStoreRef.current = new SidebarEntriesStoreController(filteredWorkspaceEntriesByKey);
  }
  const entriesStore = entriesStoreRef.current;
  useIsomorphicLayoutEffect(() => {
    entriesStore.publish(filteredWorkspaceEntriesByKey);
  }, [entriesStore, filteredWorkspaceEntriesByKey]);

  const projectNameHints = useMemo(
    () =>
      buildProjectNameHints(
        list.projects.map((project) => ({
          key: project.viewKey,
          name: project.projectName,
          path: project.iconWorkingDir,
        })),
      ),
    [list.projects],
  );
  const displayValue = useMemo<SidebarDisplayModel>(
    () => ({
      allProjects: list.projects,
      resolvedProjectFilters,
      workspaceSortSupported: list.workspaceSortSupported,
      stripProjects,
      listQuietCount: listFold.quietCount,
      projectNameHints,
    }),
    [
      list.projects,
      list.workspaceSortSupported,
      listFold.quietCount,
      projectNameHints,
      resolvedProjectFilters,
      stripProjects,
    ],
  );
  const listValue = useMemo<SidebarListModel>(
    () => ({
      ...list,
      entriesStore,
      workspaceEntriesByKey: dynamicEntriesByKey,
      projects: listFold.projects,
      unownedWorkspaces: filteredUnownedWorkspaces,
      allProjects: list.projects,
      resolvedProjectFilters,
      hasProjectsBeforeFilter: list.projects.length > 0 || list.unownedWorkspaces.length > 0,
      groupMode,
      workspaceGroups,
      projectIconTargets: structuralProjection.projectIconTargets,
      pinnedGroups: structuralProjection.pinnedGroups,
      collapsedProjectKeys,
      toggleProjectCollapsed,
      shortcutModel,
      nestingDepthByWorkspaceKey,
    }),
    [
      collapsedProjectKeys,
      dynamicEntriesByKey,
      entriesStore,
      filteredUnownedWorkspaces,
      groupMode,
      list,
      listFold.projects,
      nestingDepthByWorkspaceKey,
      resolvedProjectFilters,
      shortcutModel,
      structuralProjection,
      toggleProjectCollapsed,
      workspaceGroups,
    ],
  );
  const value = useMemo<SidebarModel>(
    () => ({
      shortcutModel,
    }),
    [shortcutModel],
  );

  return (
    <SidebarModelContext.Provider value={value}>
      <SidebarDisplayModelContext.Provider value={displayValue}>
        <SidebarListModelContext.Provider value={listValue}>
          <SidebarAllWorkspaceEntriesContext.Provider value={workspaceEntriesByKey}>
            <SidebarChildWorkspaceCountsContext.Provider value={childWorkspaceCounts}>
              {children}
            </SidebarChildWorkspaceCountsContext.Provider>
          </SidebarAllWorkspaceEntriesContext.Provider>
        </SidebarListModelContext.Provider>
      </SidebarDisplayModelContext.Provider>
    </SidebarModelContext.Provider>
  );
}

const EMPTY_COUNTS: ReadonlyMap<string, number> = new Map();

/**
 * Subagent workspace rows under each thread row. Its own context, kept identical across
 * projections that did not change it, so a thread's fold row re-renders only when its count moves.
 */
const SidebarChildWorkspaceCountsContext = createContext<ReadonlyMap<string, number>>(EMPTY_COUNTS);

export function useSidebarChildWorkspaceCount(workspaceKey: string): number {
  return useContext(SidebarChildWorkspaceCountsContext).get(workspaceKey) ?? 0;
}

/** Fork: every hydrated row, filters aside. Changes on every status update. */
export function useSidebarAllWorkspaceEntries(): ReadonlyMap<string, SidebarWorkspaceEntry> {
  return useContext(SidebarAllWorkspaceEntriesContext);
}

function useStableCountMap(next: ReadonlyMap<string, number>): ReadonlyMap<string, number> {
  const previous = useRef(EMPTY_COUNTS);
  const current = previous.current;
  const same =
    current.size === next.size && [...next].every(([key, count]) => current.get(key) === count);
  if (!same) previous.current = next;
  return previous.current;
}

export function useSidebarModel(): SidebarModel {
  const model = useContext(SidebarModelContext);
  if (!model) throw new Error("SidebarModelProvider is required");
  return model;
}

export function useSidebarDisplayModel(): SidebarDisplayModel {
  const model = useContext(SidebarDisplayModelContext);
  if (!model) throw new Error("SidebarModelProvider is required");
  return model;
}

export function useSidebarListModel(): SidebarListModel {
  const model = useContext(SidebarListModelContext);
  if (!model) throw new Error("SidebarModelProvider is required");
  return model;
}

export function useSidebarEntriesMap(
  entriesStore: SidebarEntriesStore,
): ReadonlyMap<string, SidebarWorkspaceEntry> {
  return useSyncExternalStore(
    entriesStore.subscribeAll,
    entriesStore.getSnapshot,
    entriesStore.getSnapshot,
  );
}
