import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { usePathname } from "expo-router";
import { useTranslation } from "react-i18next";
import { useSidebarRowItems } from "@/components/sidebar/display-preferences/model";
import { usePublishProjectOrderKeys } from "@/components/sidebar/project-order";
import { resolveQuietKeep, splitQuietProjects } from "@/components/sidebar/quiet-projects";
import { sortProjectsByUrgency } from "@/components/sidebar/urgent-sort";
import { filterWorkspacesByLabels } from "@/components/sidebar/sidebar-labels";
import {
  filterWorkspacesByProjects,
  resolveActiveProjectFilters,
} from "@/components/sidebar/sidebar-project-filter";
import {
  useSidebarSelectedWorkspace,
  useSidebarWorkspaceHighlightEnabled,
} from "@/components/sidebar/sidebar-selected-workspace";
import { useShowShortcutBadges } from "@/hooks/use-show-shortcut-badges";
import { usePinnedSidebarKeys } from "@/hooks/use-sidebar-pins";
import { useSidebarWorkspaceEntries } from "@/hooks/use-sidebar-workspace-entries";
import { useSidebarWorkspaceParents } from "@/hooks/use-sidebar-workspace-parents";
import {
  shouldShowSidebarHostLabels,
  useQuietProjectKeys,
  useSidebarWorkspacesList,
  type SidebarProjectEntry,
  type SidebarWorkspaceEntry,
  type SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import type { HostBadgeModel } from "@/hosts/appearance";
import { useHostBadges } from "@/hosts/use-host-badges";
import { useProjectIcons } from "@/projects/icons";
import { useHostFeatureMap } from "@/runtime/host-features";
import { useHostRuntimeConnectionStatuses, useHosts } from "@/runtime/host-runtime";
import { useLastWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { useSidebarQuietFoldStore } from "@/stores/sidebar-quiet-fold-store";
import {
  hasActiveSidebarLabelFilter,
  useSidebarViewStore,
  type SidebarGroupMode,
} from "@/stores/sidebar-view-store";
import { buildProjectNameHints } from "@/utils/project-display-name";
import { resolveSidebarProjectIconTargets } from "@/utils/sidebar-project-row-model";
import type { SidebarShortcutModel } from "@/utils/sidebar-shortcuts";
import {
  hasAuthoritativeWorkspaceLabelCatalog,
  useWorkspaceLabelProjection,
} from "@/workspace-labels";
import { buildSidebarProjection, buildSidebarShortcutsProjection } from "./projection";
import type { HostSidebarCapabilities, SidebarProjection } from "./types";

const EMPTY_WORKSPACE_ENTRIES: ReadonlyMap<string, SidebarWorkspaceEntry> = new Map();
const EMPTY_PLACEMENTS: SidebarWorkspacePlacement[] = [];
const EMPTY_PROJECTS: SidebarProjectEntry[] = [];
const EMPTY_STRINGS: readonly string[] = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_ICONS: ReadonlyMap<string, string | null> = new Map();
const EMPTY_BADGES: ReadonlyMap<string, HostBadgeModel> = new Map();
const EMPTY_NAME_HINTS: ReadonlyMap<string, string> = new Map();
const EMPTY_STRIP_PROJECTS: SidebarDisplayModel["stripProjects"] = { active: [], quiet: [] };
const NOOP = () => {};
const useIsomorphicLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

const EMPTY_SHORTCUT_MODEL: SidebarShortcutModel = {
  shortcutTargets: [],
  shortcutIndexByWorkspaceKey: new Map(),
};

const EMPTY_PROJECTION: SidebarProjection = {
  sections: [],
  visibleKeys: EMPTY_STRINGS,
  shortcuts: EMPTY_SHORTCUT_MODEL,
  scrollTestID: "sidebar-project-workspace-list-scroll",
};

class ExternalValueStore<T> {
  private snapshot: T;
  private readonly listeners = new Set<() => void>();

  constructor(initial: T) {
    this.snapshot = initial;
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  publishSilent(next: T): void {
    this.snapshot = next;
  }

  publish(next: T, isEqual: (a: T, b: T) => boolean = Object.is): void {
    if (isEqual(this.snapshot, next)) return;
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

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

type ArrangementBucket = "project" | "grouped";

interface ExpandedStoreState {
  bucket: ArrangementBucket | null;
  keys: ReadonlySet<string>;
  scrollResetVersion: number;
}

function arrangementBucketFor(groupMode: SidebarGroupMode): ArrangementBucket {
  return groupMode === "project" ? "project" : "grouped";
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

export interface SidebarModel {
  shortcutModel: SidebarShortcutModel;
}

export interface SidebarVisualSnapshot {
  projection: SidebarProjection;
  scrollResetVersion: number;
}

export interface SidebarListMeta {
  entriesStore: SidebarEntriesStore;
  isInitialLoad: boolean;
  isRevalidating: boolean;
  refreshAll: () => void;
}

export interface SidebarModelStores {
  shortcutStore: ExternalValueStore<SidebarModel>;
  displayStore: ExternalValueStore<SidebarDisplayModel>;
  visualStore: ExternalValueStore<SidebarVisualSnapshot>;
  listMetaStore: ExternalValueStore<SidebarListMeta>;
  entriesStore: SidebarEntriesStoreController;
  /**
   * Fork: every hydrated row, before any filter: what "waiting on you in any project" reads. Its
   * own store because it changes on every status update, which the other models must not.
   */
  allEntriesStore: ExternalValueStore<ReadonlyMap<string, SidebarWorkspaceEntry>>;
  /**
   * Fork: the projects the list shows, in list order. Read only when a row drag lands, to save the
   * order the user saw when the drag switches the sort to Manual; never rendered, so silent.
   */
  shownProjectsStore: ExternalValueStore<readonly SidebarProjectEntry[]>;
  expandedStore: ExternalValueStore<ExpandedStoreState>;
  toggleExpanded: (expandKey: string) => void;
  commitArrangementBucket: (bucket: ArrangementBucket) => void;
}

function createSidebarModelStores(): SidebarModelStores {
  const entriesStore = new SidebarEntriesStoreController(EMPTY_WORKSPACE_ENTRIES);
  const expandedStore = new ExternalValueStore<ExpandedStoreState>({
    bucket: null,
    keys: EMPTY_STRING_SET,
    scrollResetVersion: 0,
  });

  const toggleExpanded = (expandKey: string) => {
    const current = expandedStore.getSnapshot();
    const next = new Set(current.keys);
    if (!next.delete(expandKey)) {
      next.add(expandKey);
    }
    expandedStore.publish({ ...current, keys: next });
  };

  const commitArrangementBucket = (bucket: ArrangementBucket) => {
    const current = expandedStore.getSnapshot();
    if (current.bucket === bucket) return;
    if (current.bucket === null) {
      expandedStore.publishSilent({ ...current, bucket });
      return;
    }
    expandedStore.publish({
      bucket,
      keys: EMPTY_STRING_SET,
      scrollResetVersion: current.scrollResetVersion + 1,
    });
  };

  return {
    shortcutStore: new ExternalValueStore<SidebarModel>({
      shortcutModel: EMPTY_SHORTCUT_MODEL,
    }),
    displayStore: new ExternalValueStore<SidebarDisplayModel>({
      allProjects: EMPTY_PROJECTS,
      resolvedProjectFilters: EMPTY_STRINGS,
      workspaceSortSupported: true,
      stripProjects: EMPTY_STRIP_PROJECTS,
      listQuietCount: 0,
      projectNameHints: EMPTY_NAME_HINTS,
    }),
    visualStore: new ExternalValueStore<SidebarVisualSnapshot>({
      projection: EMPTY_PROJECTION,
      scrollResetVersion: 0,
    }),
    listMetaStore: new ExternalValueStore<SidebarListMeta>({
      entriesStore,
      isInitialLoad: true,
      isRevalidating: false,
      refreshAll: NOOP,
    }),
    entriesStore,
    allEntriesStore: new ExternalValueStore<ReadonlyMap<string, SidebarWorkspaceEntry>>(
      EMPTY_WORKSPACE_ENTRIES,
    ),
    shownProjectsStore: new ExternalValueStore<readonly SidebarProjectEntry[]>(EMPTY_PROJECTS),
    expandedStore,
    toggleExpanded,
    commitArrangementBucket,
  };
}

function areDisplayModelsEqual(a: SidebarDisplayModel, b: SidebarDisplayModel): boolean {
  if (
    a.allProjects !== b.allProjects ||
    a.workspaceSortSupported !== b.workspaceSortSupported ||
    a.stripProjects !== b.stripProjects ||
    a.listQuietCount !== b.listQuietCount ||
    a.projectNameHints !== b.projectNameHints ||
    a.resolvedProjectFilters.length !== b.resolvedProjectFilters.length
  ) {
    return false;
  }
  for (let i = 0; i < a.resolvedProjectFilters.length; i += 1) {
    if (a.resolvedProjectFilters[i] !== b.resolvedProjectFilters[i]) return false;
  }
  return true;
}

function areShortcutModelsEqual(a: SidebarModel, b: SidebarModel): boolean {
  return a.shortcutModel === b.shortcutModel;
}

function areVisualSnapshotsEqual(a: SidebarVisualSnapshot, b: SidebarVisualSnapshot): boolean {
  return a.projection === b.projection && a.scrollResetVersion === b.scrollResetVersion;
}

function areListMetasEqual(a: SidebarListMeta, b: SidebarListMeta): boolean {
  return (
    a.entriesStore === b.entriesStore &&
    a.isInitialLoad === b.isInitialLoad &&
    a.isRevalidating === b.isRevalidating &&
    a.refreshAll === b.refreshAll
  );
}

const SidebarModelStoresContext = createContext<SidebarModelStores | null>(null);

function useSidebarFilteredData(options: { entriesEnabled: boolean }) {
  const list = useSidebarWorkspacesList({ enabled: true });
  const showBackground = useSidebarViewStore((state) => state.showBackground);
  const groupMode = useSidebarViewStore((state) => state.groupMode);
  const workspaceSort = useSidebarViewStore((state) => state.workspaceSort);
  const labelFilter = useSidebarViewStore((state) => state.labelFilter);
  const projectFilters = useSidebarViewStore((state) => state.projectFilters);
  const hostFilters = useSidebarViewStore((state) => state.hostFilters);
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
  const hasActiveHostFilter = hostFilters.length > 0;
  const resolvedProjectFilters = useMemo(
    () =>
      resolveActiveProjectFilters(
        projectFilters,
        new Set(list.projects.map((project) => project.viewKey)),
      ),
    [projectFilters, list.projects],
  );
  const hasActiveProjectFilter = resolvedProjectFilters.length > 0;

  // Fork: Urgent first reorders projects by live status, which only the hydrated entries carry.
  const sortsByUrgency = workspaceSort === "urgent" && groupMode === "project";
  const needsEntries =
    options.entriesEnabled ||
    groupMode !== "project" ||
    hasActiveLabelFilter ||
    !showBackground ||
    sortsByUrgency;
  const workspaceEntriesByKey = useSidebarWorkspaceEntries(list.workspacePlacements, needsEntries);

  // Fork: background and label filters decide which workspaces show at all; the project filter
  // only narrows the list. The strip lists every project the display filters leave, so the project
  // filter can never hide the chip you would tap to clear it.
  const displayWorkspaceEntries = useMemo(
    () =>
      needsEntries
        ? filterWorkspacesByLabels({
            workspaces: [...workspaceEntriesByKey.values()].filter(
              (workspace) => showBackground || !workspace.background,
            ),
            ...labelFilter,
          })
        : [],
    [showBackground, labelFilter, needsEntries, workspaceEntriesByKey],
  );
  const filteredWorkspaceEntriesByKey = useMemo(() => {
    if (!needsEntries) return EMPTY_WORKSPACE_ENTRIES;
    const filtered = filterWorkspacesByProjects({
      workspaces: displayWorkspaceEntries,
      projectFilters: resolvedProjectFilters,
    });
    return new Map(filtered.map((workspace) => [workspace.workspaceKey, workspace]));
  }, [displayWorkspaceEntries, needsEntries, resolvedProjectFilters]);

  // Status updates rebuild the entries but rarely the key set; keeping the previous set keeps
  // `displayProjects` (and every model built on it) the same object.
  const displayWorkspaceKeysRef = useRef<Set<string>>(new Set());
  const displayWorkspaceKeys = useMemo(() => {
    const next = new Set(displayWorkspaceEntries.map((workspace) => workspace.workspaceKey));
    if (areStringSetsEqual(displayWorkspaceKeysRef.current, next)) {
      return displayWorkspaceKeysRef.current;
    }
    displayWorkspaceKeysRef.current = next;
    return next;
  }, [displayWorkspaceEntries]);

  // The two filters prune differently on purpose. The project filter is a membership test on the
  // project itself, so a project you filtered TO survives even with no workspaces. The label
  // filter can only ask about workspaces, so a project it empties has nothing left to show.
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
  const narrowedProjects = useMemo(() => {
    if (!hasActiveProjectFilter) return displayProjects;
    const included = new Set(resolvedProjectFilters);
    return displayProjects.filter((project) => included.has(project.viewKey));
  }, [displayProjects, hasActiveProjectFilter, resolvedProjectFilters]);
  const urgencyEntries = sortsByUrgency ? filteredWorkspaceEntriesByKey : EMPTY_WORKSPACE_ENTRIES;
  const orderedProjects = useMemo(
    () =>
      sortsByUrgency ? sortProjectsByUrgency(narrowedProjects, urgencyEntries) : narrowedProjects,
    [narrowedProjects, sortsByUrgency, urgencyEntries],
  );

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
    displayWorkspaceKeys,
    hasActiveLabelFilter,
    hasActiveProjectFilter,
    list.unownedWorkspaces,
    showBackground,
  ]);

  const pinnable = useMemo(
    () => ({ projects: orderedProjects, unownedWorkspaces: filteredUnownedWorkspaces }),
    [orderedProjects, filteredUnownedWorkspaces],
  );
  const pinnedKeys = usePinnedSidebarKeys(pinnable, { enabled: true });

  // Fork: quiet projects (no chat activity for 3 days, nothing waiting on you, or snoozed) fold
  // into "More". Pinned chats, the open chat and filtered-to projects always stay out.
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

  // Fork: subagent workspaces nest under their parent row; folded threads hide their children.
  const serverIds = useMemo(
    () => Array.from(new Set(list.workspacePlacements.map((workspace) => workspace.serverId))),
    [list.workspacePlacements],
  );
  const parentKeyByWorkspaceKey = useSidebarWorkspaceParents(serverIds);
  usePublishProjectOrderKeys(list.projects);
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

  return {
    list,
    groupMode,
    workspaceSort,
    hasActiveHostFilter,
    hasActiveProjectFilter,
    hasActiveLabelFilter,
    resolvedProjectFilters,
    collapsedProjectKeys,
    collapsedWorkspaceGroupKeys,
    pinnedCollapsed,
    workspacesCollapsed,
    pinnedWorkspaceOrder,
    filteredWorkspaceEntriesByKey,
    /** Fork: what the list shows, after the quiet fold. */
    filteredProjects: listFold.projects,
    /** Fork: the projects every filter leaves, before the quiet fold hides any. */
    unfoldedProjectCount: orderedProjects.length,
    filteredUnownedWorkspaces,
    pinnedKeys,
    allWorkspaceEntriesByKey: workspaceEntriesByKey,
    stripProjects,
    listQuietCount: listFold.quietCount,
    quietOpen,
    projectNameHints,
    parentKeyByWorkspaceKey,
    expandedThreadKeys,
  };
}

/**
 * Fork: publishes what both producers keep live, so the project jump keys, the waiting jump and
 * the strip read current data while the sidebar is hidden too.
 */
function usePublishSharedSnapshots(stores: SidebarModelStores, data: SidebarFilteredData): void {
  const {
    allWorkspaceEntriesByKey,
    list: { projects: allProjects, workspaceSortSupported },
    resolvedProjectFilters,
    stripProjects,
    listQuietCount,
    projectNameHints,
  } = data;
  useIsomorphicLayoutEffect(() => {
    stores.allEntriesStore.publish(allWorkspaceEntriesByKey);
    stores.displayStore.publish(
      {
        allProjects,
        resolvedProjectFilters,
        workspaceSortSupported,
        stripProjects,
        listQuietCount,
        projectNameHints,
      },
      areDisplayModelsEqual,
    );
  }, [
    allProjects,
    allWorkspaceEntriesByKey,
    listQuietCount,
    projectNameHints,
    resolvedProjectFilters,
    stores,
    stripProjects,
    workspaceSortSupported,
  ]);
}

type SidebarFilteredData = ReturnType<typeof useSidebarFilteredData>;

/**
 * Mounted while the visual sidebar is active (docked or settled overlay), or during cold-hidden
 * startup until the first loaded snapshot has been committed.
 * Owns every visual subscription (directory demand, entries, pins, selection, badges, icons,
 * host capabilities, shortcut badges) and publishes structurally shared immutable snapshots.
 * Unmounting detaches all subscriptions while leaving the last committed snapshot intact so the
 * retained native view keeps its geometry, scroll range, and gesture host with zero offscreen work.
 */
function SidebarVisualProducer({ stores }: { stores: SidebarModelStores }) {
  const queryClient = useContext(QueryClientContext);
  const data = useSidebarFilteredData({ entriesEnabled: true });
  const shouldShowHostLabels = shouldShowSidebarHostLabels({
    projects: data.filteredProjects,
    unownedWorkspaces: data.filteredUnownedWorkspaces,
  });
  const projectIconTargets = useMemo(
    () => resolveSidebarProjectIconTargets(data.filteredProjects),
    [data.filteredProjects],
  );

  if (queryClient) {
    return (
      <SidebarVisualProducerWithQuery
        stores={stores}
        data={data}
        queryClient={queryClient}
        shouldShowHostLabels={shouldShowHostLabels}
        projectIconTargets={projectIconTargets}
      />
    );
  }

  return (
    <SidebarVisualProducerCore
      stores={stores}
      data={data}
      badges={EMPTY_BADGES}
      icons={EMPTY_ICONS}
    />
  );
}

function SidebarVisualProducerWithQuery({
  stores,
  data,
  queryClient,
  shouldShowHostLabels,
  projectIconTargets,
}: {
  stores: SidebarModelStores;
  data: SidebarFilteredData;
  queryClient: QueryClient;
  shouldShowHostLabels: boolean;
  projectIconTargets: ReturnType<typeof resolveSidebarProjectIconTargets>;
}) {
  const rowItems = useSidebarRowItems();
  const badges = useHostBadges({ enabled: rowItems.host && shouldShowHostLabels });
  const icons = useProjectIcons({ projects: projectIconTargets, queryClient });
  return <SidebarVisualProducerCore stores={stores} data={data} badges={badges} icons={icons} />;
}

function SidebarVisualProducerCore({
  stores,
  data,
  badges,
  icons,
}: {
  stores: SidebarModelStores;
  data: SidebarFilteredData;
  badges: ReadonlyMap<string, HostBadgeModel>;
  icons: ReadonlyMap<string, string | null>;
}): null {
  const { t } = useTranslation();

  const pathname = usePathname();
  const selectionEnabled = useSidebarWorkspaceHighlightEnabled(pathname);
  const selected = useSidebarSelectedWorkspace();
  const showShortcutBadges = useShowShortcutBadges();
  const hosts = useHosts();
  const expandedState = useSyncExternalStore(
    stores.expandedStore.subscribe,
    stores.expandedStore.getSnapshot,
    stores.expandedStore.getSnapshot,
  );

  const arrangementBucket = arrangementBucketFor(data.groupMode);
  const arrangementChanged =
    expandedState.bucket !== null && expandedState.bucket !== arrangementBucket;
  const effectiveExpanded = arrangementChanged ? EMPTY_STRING_SET : expandedState.keys;
  const effectiveScrollResetVersion = arrangementChanged
    ? expandedState.scrollResetVersion + 1
    : expandedState.scrollResetVersion;

  const allServerIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const allRelevantServerIds = useMemo(() => {
    const set = new Set(allServerIds);
    for (const workspace of data.filteredUnownedWorkspaces) {
      set.add(workspace.serverId);
    }
    if (selected?.serverId) {
      set.add(selected.serverId);
    }
    return [...set];
  }, [allServerIds, data.filteredUnownedWorkspaces, selected?.serverId]);

  const connectionStatusByServerId = useHostRuntimeConnectionStatuses(allRelevantServerIds);
  const connected = useMemo(() => {
    const online = new Set<string>();
    for (const serverId of allRelevantServerIds) {
      if (connectionStatusByServerId.get(serverId) === "online") {
        online.add(serverId);
      }
    }
    return online;
  }, [allRelevantServerIds, connectionStatusByServerId]);

  const preferredServerId =
    selected?.serverId && connected.has(selected.serverId) ? selected.serverId : null;

  const supportsMultiplicityByServerId = useHostFeatureMap(
    allRelevantServerIds,
    "workspaceMultiplicity",
  );
  const supportsNoProjectByServerId = useHostFeatureMap(
    allRelevantServerIds,
    "projectlessWorkspaces",
  );
  const supportsPinningByServerId = useHostFeatureMap(allRelevantServerIds, "workspacePinning");

  const capabilities = useMemo(() => {
    const map = new Map<string, HostSidebarCapabilities>();
    for (const serverId of allRelevantServerIds) {
      map.set(serverId, {
        workspaceMultiplicity: supportsMultiplicityByServerId.get(serverId) === true,
        projectlessWorkspaces: supportsNoProjectByServerId.get(serverId) === true,
      });
    }
    return map;
  }, [allRelevantServerIds, supportsMultiplicityByServerId, supportsNoProjectByServerId]);

  const pinning = useMemo(() => {
    const set = new Set<string>();
    for (const serverId of allRelevantServerIds) {
      if (supportsPinningByServerId.get(serverId) === true) {
        set.add(serverId);
      }
    }
    return set;
  }, [allRelevantServerIds, supportsPinningByServerId]);

  const hasProjectsBeforeFilter =
    data.list.projects.length > 0 || data.list.unownedWorkspaces.length > 0;
  const sidebarFilterEmpty =
    hasProjectsBeforeFilter &&
    data.unfoldedProjectCount === 0 &&
    data.filteredUnownedWorkspaces.length === 0;
  const hasActiveFilter =
    data.hasActiveHostFilter || data.hasActiveProjectFilter || data.hasActiveLabelFilter;
  const quietFold = useMemo(
    () => (data.listQuietCount > 0 ? { count: data.listQuietCount, open: data.quietOpen } : null),
    [data.listQuietCount, data.quietOpen],
  );

  const projection = useMemo(
    () =>
      buildSidebarProjection(
        {
          projects: data.filteredProjects,
          unownedWorkspaces: data.filteredUnownedWorkspaces,
          pinnedKeys: data.pinnedKeys,
          pinnedWorkspaceOrder: data.pinnedWorkspaceOrder,
          workspaceEntriesByKey: data.filteredWorkspaceEntriesByKey,
          projectNamesByViewKey: data.list.projectNamesByViewKey,
          groupMode: data.groupMode,
          workspaceSort: data.workspaceSort,
          workspaceSortSupported: data.list.workspaceSortSupported,
          pinnedCollapsed: data.pinnedCollapsed,
          workspacesCollapsed: data.workspacesCollapsed,
          collapsedProjectKeys: data.collapsedProjectKeys,
          collapsedWorkspaceGroupKeys: data.collapsedWorkspaceGroupKeys,
          parentKeyByWorkspaceKey: data.parentKeyByWorkspaceKey,
          expandedThreadKeys: data.expandedThreadKeys,
          t,
          selected,
          selectionEnabled,
          expanded: effectiveExpanded,
          showShortcutBadges,
          badges,
          icons,
          pinning,
          preferredServerId,
          allServerIds,
          connected,
          capabilities,
          hasActiveFilter,
          sidebarFilterEmpty,
          projectNameHints: data.projectNameHints,
          quietFold,
        },
        stores.visualStore.getSnapshot().projection,
      ),
    [
      allServerIds,
      badges,
      capabilities,
      connected,
      data.collapsedProjectKeys,
      data.collapsedWorkspaceGroupKeys,
      data.expandedThreadKeys,
      data.parentKeyByWorkspaceKey,
      data.projectNameHints,
      data.filteredProjects,
      data.filteredUnownedWorkspaces,
      data.filteredWorkspaceEntriesByKey,
      data.groupMode,
      data.list.projectNamesByViewKey,
      data.list.workspaceSortSupported,
      data.pinnedCollapsed,
      data.pinnedKeys,
      data.pinnedWorkspaceOrder,
      data.workspaceSort,
      data.workspacesCollapsed,
      effectiveExpanded,
      hasActiveFilter,
      icons,
      pinning,
      preferredServerId,
      quietFold,
      selected,
      selectionEnabled,
      showShortcutBadges,
      sidebarFilterEmpty,
      stores.visualStore,
      t,
    ],
  );

  usePublishSharedSnapshots(stores, data);
  useIsomorphicLayoutEffect(() => {
    stores.commitArrangementBucket(arrangementBucket);
    stores.entriesStore.publish(data.filteredWorkspaceEntriesByKey);
    stores.shownProjectsStore.publishSilent(data.filteredProjects);
    stores.shortcutStore.publish({ shortcutModel: projection.shortcuts }, areShortcutModelsEqual);
    stores.listMetaStore.publish(
      {
        entriesStore: stores.entriesStore,
        isInitialLoad: data.list.isInitialLoad,
        isRevalidating: data.list.isRevalidating,
        refreshAll: data.list.refreshAll,
      },
      areListMetasEqual,
    );
    stores.visualStore.publish(
      {
        projection,
        scrollResetVersion: effectiveScrollResetVersion,
      },
      areVisualSnapshotsEqual,
    );
  }, [
    arrangementBucket,
    data.filteredProjects,
    data.filteredWorkspaceEntriesByKey,
    data.list.isInitialLoad,
    data.list.isRevalidating,
    data.list.refreshAll,
    effectiveScrollResetVersion,
    projection,
    stores,
  ]);

  return null;
}

/**
 * Mounted ONLY while the sidebar is hidden AND hardware keyboard navigation is active.
 * Keeps `shortcutStore` live without waking the hidden visual list.
 */
function SidebarShortcutProducer({ stores }: { stores: SidebarModelStores }): null {
  const { t } = useTranslation();
  // Fork: entries stay hydrated so the waiting jump and Urgent first order work while hidden.
  const data = useSidebarFilteredData({ entriesEnabled: true });

  const { shortcuts } = useMemo(
    () =>
      buildSidebarShortcutsProjection(
        {
          projects: data.filteredProjects,
          unownedWorkspaces: data.filteredUnownedWorkspaces,
          pinnedKeys: data.pinnedKeys,
          pinnedWorkspaceOrder: data.pinnedWorkspaceOrder,
          workspaceEntriesByKey: data.filteredWorkspaceEntriesByKey,
          projectNamesByViewKey: data.list.projectNamesByViewKey,
          groupMode: data.groupMode,
          workspaceSort: data.workspaceSort,
          workspaceSortSupported: data.list.workspaceSortSupported,
          pinnedCollapsed: data.pinnedCollapsed,
          workspacesCollapsed: data.workspacesCollapsed,
          collapsedProjectKeys: data.collapsedProjectKeys,
          collapsedWorkspaceGroupKeys: data.collapsedWorkspaceGroupKeys,
          parentKeyByWorkspaceKey: data.parentKeyByWorkspaceKey,
          expandedThreadKeys: data.expandedThreadKeys,
          t,
        },
        stores.shortcutStore.getSnapshot().shortcutModel,
      ),
    [
      data.collapsedProjectKeys,
      data.collapsedWorkspaceGroupKeys,
      data.expandedThreadKeys,
      data.parentKeyByWorkspaceKey,
      data.filteredProjects,
      data.filteredUnownedWorkspaces,
      data.filteredWorkspaceEntriesByKey,
      data.groupMode,
      data.list.projectNamesByViewKey,
      data.list.workspaceSortSupported,
      data.pinnedCollapsed,
      data.pinnedKeys,
      data.pinnedWorkspaceOrder,
      data.workspaceSort,
      data.workspacesCollapsed,
      stores.shortcutStore,
      t,
    ],
  );

  usePublishSharedSnapshots(stores, data);
  useIsomorphicLayoutEffect(() => {
    stores.shortcutStore.publish({ shortcutModel: shortcuts }, areShortcutModelsEqual);
  }, [shortcuts, stores]);

  return null;
}

export function SidebarModelProvider({
  active,
  keyboardNavigationActive = false,
  children,
}: {
  active?: boolean;
  keyboardNavigationActive?: boolean;
  children: ReactNode;
}) {
  const [stores] = useState(createSidebarModelStores);
  const visualActive = active !== false;
  const primed = useSyncExternalStore(
    stores.listMetaStore.subscribe,
    () => !stores.listMetaStore.getSnapshot().isInitialLoad,
    () => !stores.listMetaStore.getSnapshot().isInitialLoad,
  );
  const shouldMountVisualProducer = visualActive || !primed;
  const shortcutOnlyActive = !shouldMountVisualProducer && keyboardNavigationActive;

  return (
    <SidebarModelStoresContext.Provider value={stores}>
      {shouldMountVisualProducer ? <SidebarVisualProducer stores={stores} /> : null}
      {shortcutOnlyActive ? <SidebarShortcutProducer stores={stores} /> : null}
      {children}
    </SidebarModelStoresContext.Provider>
  );
}

export function useSidebarModelStores(): SidebarModelStores {
  const stores = useContext(SidebarModelStoresContext);
  if (!stores) throw new Error("SidebarModelProvider is required");
  return stores;
}

export function useSidebarModel(): SidebarModel {
  const stores = useSidebarModelStores();
  return useSyncExternalStore(
    stores.shortcutStore.subscribe,
    stores.shortcutStore.getSnapshot,
    stores.shortcutStore.getSnapshot,
  );
}

export function useSidebarDisplayModel(): SidebarDisplayModel {
  const stores = useSidebarModelStores();
  return useSyncExternalStore(
    stores.displayStore.subscribe,
    stores.displayStore.getSnapshot,
    stores.displayStore.getSnapshot,
  );
}

/** Fork: every hydrated row, filters aside. Changes on every status update. */
export function useSidebarAllWorkspaceEntries(): ReadonlyMap<string, SidebarWorkspaceEntry> {
  const stores = useSidebarModelStores();
  return useSyncExternalStore(
    stores.allEntriesStore.subscribe,
    stores.allEntriesStore.getSnapshot,
    stores.allEntriesStore.getSnapshot,
  );
}

export function useSidebarListMeta(): SidebarListMeta {
  const stores = useSidebarModelStores();
  return useSyncExternalStore(
    stores.listMetaStore.subscribe,
    stores.listMetaStore.getSnapshot,
    stores.listMetaStore.getSnapshot,
  );
}

export function useSidebarVisualSnapshot(): SidebarVisualSnapshot {
  const stores = useSidebarModelStores();
  return useSyncExternalStore(
    stores.visualStore.subscribe,
    stores.visualStore.getSnapshot,
    stores.visualStore.getSnapshot,
  );
}

const NOOP_SUBSCRIBE = () => NOOP;
const GET_EMPTY_ENTRIES = () => EMPTY_WORKSPACE_ENTRIES;

export function useSidebarEntriesMap(
  entriesStore: SidebarEntriesStore,
  enabled = true,
): ReadonlyMap<string, SidebarWorkspaceEntry> {
  return useSyncExternalStore(
    enabled ? entriesStore.subscribeAll : NOOP_SUBSCRIBE,
    enabled ? entriesStore.getSnapshot : GET_EMPTY_ENTRIES,
    enabled ? entriesStore.getSnapshot : GET_EMPTY_ENTRIES,
  );
}
