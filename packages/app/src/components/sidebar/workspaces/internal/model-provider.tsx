import React, {
  createContext,
  useCallback,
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
import { useTranslation } from "react-i18next";
import { useSidebarRowItems } from "@/components/sidebar/display-preferences/model";
import {
  findProjectForWorkspace,
  lastOpenWorkspaceKeys,
} from "@/components/sidebar/project-last-chat";
import { usePublishProjectOrderKeys } from "@/components/sidebar/project-order";
import { resolveQuietKeep, splitQuietProjects } from "@/components/sidebar/quiet-projects";
import { sortProjectsByUrgency } from "@/components/sidebar/urgent-sort";
import {
  filterWorkspacesByLabels,
  resolveActiveLabelFilter,
} from "@/components/sidebar/sidebar-labels";
import {
  filterWorkspacesByProjects,
  resolveActiveProjectFilters,
} from "@/components/sidebar/sidebar-project-filter";
import {
  useSidebarSelectedWorkspace,
  useSidebarWorkspaceHighlightEnabled,
} from "@/components/sidebar/sidebar-selected-workspace";
import { usePinnedSidebarKeys } from "@/hooks/use-sidebar-pins";
import { useSidebarWorkspaceEntries } from "@/hooks/use-sidebar-workspace-entries";
import { useSidebarWorkspaceParents } from "@/hooks/use-sidebar-workspace-parents";
import {
  formatRegisteredHostIdsKey,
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
import {
  getHostRuntimeStore,
  useHostRuntimeConnectionStatuses,
  useHosts,
} from "@/runtime/host-runtime";
import type { ShortcutBadgeTarget } from "@/keyboard/shortcut-badges";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useLastWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarLastChatStore } from "@/stores/sidebar-last-chat-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { useSidebarQuietFoldStore } from "@/stores/sidebar-quiet-fold-store";
import {
  hasActiveSidebarLabelFilter,
  type SidebarLabelFilter,
  useSidebarViewStore,
  type SidebarGroupMode,
} from "@/stores/sidebar-view-store";
import { buildProjectNameHints } from "@/utils/project-display-name";
import { resolveSidebarProjectIconTargets } from "@/utils/sidebar-project-row-model";
import type { SidebarShortcutModel } from "@/utils/sidebar-shortcuts";
import { useWorkspaceLabelProjection } from "@/workspace-labels";
import {
  buildSidebarProjection,
  buildSidebarShortcutsProjection,
  resolveEffectiveSidebarSelection,
} from "./projection";
import type { HostSidebarCapabilities, SidebarProjection, WorkspaceRef } from "./types";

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

class KeyedListeners {
  private readonly listenersByKey = new Map<string, Set<() => void>>();

  subscribeKey = (key: string, listener: () => void) => {
    let listeners = this.listenersByKey.get(key);
    if (!listeners) {
      listeners = new Set();
      this.listenersByKey.set(key, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = this.listenersByKey.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listenersByKey.delete(key);
      }
    };
  };

  subscribeKeys = (keys: readonly string[], listener: () => void) => {
    const unsubscribes = keys.map((key) => this.subscribeKey(key, listener));
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  };

  notifyKeys(keys: readonly string[]): void {
    if (this.listenersByKey.size === 0 || keys.length === 0) return;
    const notified = new Set<() => void>();
    for (const key of keys) {
      const listeners = this.listenersByKey.get(key);
      if (!listeners) continue;
      for (const listener of listeners) {
        if (!notified.has(listener)) {
          notified.add(listener);
          listener();
        }
      }
    }
  }
}

export interface SidebarEntriesStore {
  getSnapshot: () => ReadonlyMap<string, SidebarWorkspaceEntry>;
  getEntry: (workspaceKey: string) => SidebarWorkspaceEntry | undefined;
  subscribeKey: (workspaceKey: string, listener: () => void) => () => void;
  subscribeKeys: (keys: readonly string[], listener: () => void) => () => void;
  subscribeAll: (listener: () => void) => () => void;
}

class SidebarEntriesStoreController implements SidebarEntriesStore {
  private snapshot: ReadonlyMap<string, SidebarWorkspaceEntry>;
  private readonly allListeners = new Set<() => void>();
  private readonly keyedListeners = new KeyedListeners();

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

  subscribeKey = this.keyedListeners.subscribeKey;

  subscribeKeys = this.keyedListeners.subscribeKeys;

  publish(nextSnapshot: ReadonlyMap<string, SidebarWorkspaceEntry>): void {
    const prevSnapshot = this.snapshot;
    if (prevSnapshot === nextSnapshot) return;

    const changedKeys: string[] = [];
    for (const [key, nextEntry] of nextSnapshot) {
      if (prevSnapshot.get(key) !== nextEntry) {
        changedKeys.push(key);
      }
    }
    for (const key of prevSnapshot.keys()) {
      if (!nextSnapshot.has(key)) {
        changedKeys.push(key);
      }
    }
    if (changedKeys.length === 0) return;

    this.snapshot = nextSnapshot;

    for (const listener of this.allListeners) {
      listener();
    }
    this.keyedListeners.notifyKeys(changedKeys);
  }
}

interface SidebarSelectionSnapshot {
  raw: WorkspaceRef | null;
  effective: WorkspaceRef | null;
  effectiveKey: string | null;
}

const EMPTY_SELECTION_SNAPSHOT: SidebarSelectionSnapshot = {
  raw: null,
  effective: null,
  effectiveKey: null,
};

function areWorkspaceRefsEqual(a: WorkspaceRef | null, b: WorkspaceRef | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.serverId === b.serverId && a.workspaceId === b.workspaceId;
}

class SidebarSelectionStoreController {
  private snapshot: SidebarSelectionSnapshot = EMPTY_SELECTION_SNAPSHOT;
  private readonly keyedListeners = new KeyedListeners();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getEffectiveKey = (): string | null => this.snapshot.effectiveKey;

  getEffectiveSelection = (): WorkspaceRef | null => this.snapshot.effective;

  getRawServerId = (): string | null => this.snapshot.raw?.serverId ?? null;

  isKeySelected = (workspaceKey: string): boolean => this.snapshot.effectiveKey === workspaceKey;

  subscribeKey = this.keyedListeners.subscribeKey;

  subscribeKeys = this.keyedListeners.subscribeKeys;

  publish(next: { raw: WorkspaceRef | null; effective: WorkspaceRef | null }): void {
    const prev = this.snapshot;
    const nextEffectiveKey = next.effective
      ? `${next.effective.serverId}:${next.effective.workspaceId}`
      : null;
    const rawEqual = areWorkspaceRefsEqual(prev.raw, next.raw);
    const effectiveEqual = prev.effectiveKey === nextEffectiveKey;
    if (rawEqual && effectiveEqual) return;

    const prevEffectiveKey = prev.effectiveKey;
    this.snapshot = {
      raw: rawEqual ? prev.raw : next.raw,
      effective: effectiveEqual ? prev.effective : next.effective,
      effectiveKey: nextEffectiveKey,
    };

    if (effectiveEqual) return;
    const changedKeys: string[] = [];
    if (prevEffectiveKey !== null) changedKeys.push(prevEffectiveKey);
    if (nextEffectiveKey !== null) changedKeys.push(nextEffectiveKey);
    this.keyedListeners.notifyKeys(changedKeys);
    for (const listener of this.listeners) listener();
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
  resolvedLabelFilter: SidebarLabelFilter;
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
  primedStore: ExternalValueStore<string | null>;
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
  selectionStore: SidebarSelectionStoreController;
  expandedStore: ExternalValueStore<ExpandedStoreState>;
  toggleExpanded: (expandKey: string) => void;
  commitArrangementBucket: (bucket: ArrangementBucket) => void;
}

function createSidebarModelStores(): SidebarModelStores {
  const entriesStore = new SidebarEntriesStoreController(EMPTY_WORKSPACE_ENTRIES);
  const selectionStore = new SidebarSelectionStoreController();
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
      resolvedLabelFilter: { labels: [] },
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
    primedStore: new ExternalValueStore<string | null>(null),
    entriesStore,
    allEntriesStore: new ExternalValueStore<ReadonlyMap<string, SidebarWorkspaceEntry>>(
      EMPTY_WORKSPACE_ENTRIES,
    ),
    shownProjectsStore: new ExternalValueStore<readonly SidebarProjectEntry[]>(EMPTY_PROJECTS),
    selectionStore,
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
    a.resolvedLabelFilter !== b.resolvedLabelFilter ||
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

function useSidebarFilteredData(options: {
  entriesEnabled: boolean;
  demandEnabled: boolean;
  initialPreviousEntries?: ReadonlyMap<string, SidebarWorkspaceEntry>;
}) {
  const list = useSidebarWorkspacesList({ enabled: true, demandEnabled: options.demandEnabled });
  const showBackground = useSidebarViewStore((state) => state.showBackground);
  const groupMode = useSidebarViewStore((state) => state.groupMode);
  const workspaceSort = useSidebarViewStore((state) => state.workspaceSort);
  const labelFilter = useSidebarViewStore((state) => state.labelFilter);
  const projectFilters = useSidebarViewStore((state) => state.projectFilters);
  const hostFilters = useSidebarViewStore((state) => state.hostFilters);
  const labelProjection = useWorkspaceLabelProjection();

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
    hasActiveSidebarLabelFilter(labelFilter) ||
    !showBackground ||
    sortsByUrgency;
  const workspaceEntriesByKey = useSidebarWorkspaceEntries(
    list.workspacePlacements,
    needsEntries,
    options.initialPreviousEntries,
  );

  const resolvedLabelFilter = useMemo(
    () =>
      resolveActiveLabelFilter({
        filter: labelFilter,
        projection: labelProjection,
        workspaces: workspaceEntriesByKey.values(),
      }),
    [labelFilter, labelProjection, workspaceEntriesByKey],
  );
  const hasActiveLabelFilter = hasActiveSidebarLabelFilter(resolvedLabelFilter);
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
            ...resolvedLabelFilter,
          })
        : [],
    [showBackground, resolvedLabelFilter, needsEntries, workspaceEntriesByKey],
  );
  const filteredWorkspaceEntriesByKey = useMemo(() => {
    if (!needsEntries) return EMPTY_WORKSPACE_ENTRIES;
    if (showBackground && !hasActiveProjectFilter && !hasActiveLabelFilter) {
      return workspaceEntriesByKey;
    }
    const filtered = filterWorkspacesByProjects({
      workspaces: displayWorkspaceEntries,
      projectFilters: resolvedProjectFilters,
    });
    return new Map(filtered.map((workspace) => [workspace.workspaceKey, workspace]));
  }, [
    displayWorkspaceEntries,
    hasActiveLabelFilter,
    hasActiveProjectFilter,
    needsEntries,
    resolvedProjectFilters,
    showBackground,
    workspaceEntriesByKey,
  ]);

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
  const hosts = useHosts();
  const projectNameHints = useMemo(() => {
    const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
    return buildProjectNameHints(
      list.projects.map((project) => ({
        key: project.viewKey,
        name: project.projectName,
        path: project.iconWorkingDir,
        hostLabel: labels.get(project.hosts[0]?.serverId ?? ""),
      })),
    );
  }, [hosts, list.projects]);

  return {
    list,
    groupMode,
    workspaceSort,
    hasActiveHostFilter,
    hasActiveProjectFilter,
    hasActiveLabelFilter,
    resolvedLabelFilter,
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
    resolvedLabelFilter,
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
        resolvedLabelFilter,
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
    resolvedLabelFilter,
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
 * Owns structural placement, live entries, badges, icons, and host capabilities, publishing
 * structurally shared immutable snapshots. Unmounting detaches all subscriptions while leaving
 * the last committed snapshot intact so the retained native view keeps its geometry, scroll
 * range, and gesture host with zero offscreen work.
 */
function SidebarVisualProducer({
  stores,
  demandEnabled,
}: {
  stores: SidebarModelStores;
  demandEnabled: boolean;
}) {
  const queryClient = useContext(QueryClientContext);
  const data = useSidebarFilteredData({
    entriesEnabled: true,
    demandEnabled,
    initialPreviousEntries: stores.entriesStore.getSnapshot(),
  });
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

/**
 * Always mounted inside `SidebarModelProvider` so active workspace selection stays live even when
 * the mobile drawer is closed (`active === false`). Isolates Expo Router context changes behind
 * `selectionStore`'s keyed subscriptions so switching workspaces wakes strictly the 2 affected
 * rows (and any collapsed/truncated section whose hidden set contains old or new selection).
 */
function SidebarSelectionSync({ stores }: { stores: SidebarModelStores }): null {
  const selected = useSidebarSelectedWorkspace();
  const selectionEnabled = useSidebarWorkspaceHighlightEnabled();
  const groupMode = useSidebarViewStore((state) => state.groupMode);
  const effective = useMemo(
    () => resolveEffectiveSidebarSelection({ selected, selectionEnabled, groupMode }),
    [groupMode, selected, selectionEnabled],
  );

  useIsomorphicLayoutEffect(() => {
    stores.selectionStore.publish({ raw: selected, effective });
  }, [effective, selected, stores]);

  return null;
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
    return [...set];
  }, [allServerIds, data.filteredUnownedWorkspaces]);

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

  const lastChatByProject = useSidebarLastChatStore((state) => state.byProject);
  // Changes only when the open chat is of another project, so a switch inside one stays cheap.
  const getOpenProject = useCallback(() => {
    const open = stores.selectionStore.getEffectiveSelection();
    return open && findProjectForWorkspace(data.filteredProjects, open);
  }, [data.filteredProjects, stores]);
  const openProjectViewKey = useSyncExternalStore(
    stores.selectionStore.subscribe,
    getOpenProject,
    getOpenProject,
  );
  const lastOpenKeys = useMemo(
    () =>
      lastOpenWorkspaceKeys({
        byProject: lastChatByProject,
        projectViewKeys: data.filteredProjects.map((project) => project.viewKey),
        groupedByProject: data.groupMode === "project",
        openProjectViewKey,
      }),
    [data.filteredProjects, data.groupMode, lastChatByProject, openProjectViewKey],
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
          expanded: effectiveExpanded,
          badges,
          icons,
          pinning,
          allServerIds,
          connected,
          capabilities,
          hasActiveFilter,
          sidebarFilterEmpty,
          isInitialLoad: data.list.isInitialLoad,
          projectNameHints: data.projectNameHints,
          quietFold,
          lastOpenKeys,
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
      data.list.isInitialLoad,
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
      lastOpenKeys,
      pinning,
      quietFold,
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
    if (data.list.allCachedDirectoriesSettled) {
      stores.primedStore.publish(data.list.registeredHostIdsKey);
    }
  }, [
    arrangementBucket,
    data.filteredProjects,
    data.filteredWorkspaceEntriesByKey,
    data.list.allCachedDirectoriesSettled,
    data.list.isInitialLoad,
    data.list.isRevalidating,
    data.list.refreshAll,
    data.list.registeredHostIdsKey,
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
  const data = useSidebarFilteredData({ entriesEnabled: true, demandEnabled: true });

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

function getRegisteredHostIdsKey(): string {
  return formatRegisteredHostIdsKey(getHostRuntimeStore().getHosts());
}

function subscribeRegisteredHostIdsKey(onStoreChange: () => void): () => void {
  return getHostRuntimeStore().subscribeHostList(onStoreChange);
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
  const hostIdsKey = useSyncExternalStore(
    subscribeRegisteredHostIdsKey,
    getRegisteredHostIdsKey,
    getRegisteredHostIdsKey,
  );
  const primedHostIdsKey = useSyncExternalStore(
    stores.primedStore.subscribe,
    stores.primedStore.getSnapshot,
    stores.primedStore.getSnapshot,
  );
  const primed = primedHostIdsKey === hostIdsKey;
  const shouldMountVisualProducer = visualActive || !primed;
  const shortcutOnlyActive = !shouldMountVisualProducer && keyboardNavigationActive;

  return (
    <SidebarModelStoresContext.Provider value={stores}>
      <SidebarSelectionSync stores={stores} />
      {shouldMountVisualProducer ? (
        <SidebarVisualProducer
          stores={stores}
          demandEnabled={visualActive || keyboardNavigationActive}
        />
      ) : null}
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

/**
 * Captures the enclosing `SidebarModelProvider` context into an opaque wrapper function so a
 * portaled trigger (e.g. `VerticalBarSlot`) can re-provide it without exposing backing stores.
 */
export function useSidebarModelPortalBridge(): (children: ReactNode) => ReactNode {
  const stores = useSidebarModelStores();
  return useCallback(
    (children: ReactNode) => (
      <SidebarModelStoresContext.Provider value={stores}>
        {children}
      </SidebarModelStoresContext.Provider>
    ),
    [stores],
  );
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

export function useSidebarWorkspaceEntry(workspaceKey: string): SidebarWorkspaceEntry | undefined {
  const stores = useSidebarModelStores();
  const subscribe = useCallback(
    (listener: () => void) => stores.entriesStore.subscribeKey(workspaceKey, listener),
    [stores, workspaceKey],
  );
  const getSnapshot = useCallback(
    () => stores.entriesStore.getEntry(workspaceKey),
    [stores, workspaceKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useIsSidebarRowSelected(workspaceKey: string): boolean {
  const stores = useSidebarModelStores();
  const subscribe = useCallback(
    (listener: () => void) => stores.selectionStore.subscribeKey(workspaceKey, listener),
    [stores, workspaceKey],
  );
  const getSnapshot = useCallback(
    () => stores.selectionStore.isKeySelected(workspaceKey),
    [stores, workspaceKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Fork: the row numbers show while the workspace jump modifiers are held (see the badge store). */
function showsWorkspaceShortcutBadges(state: {
  shortcutBadgeTarget: ShortcutBadgeTarget | null;
}): boolean {
  return state.shortcutBadgeTarget === "workspace";
}

export function useSidebarRowShortcut(workspaceKey: string): number | null {
  const stores = useSidebarModelStores();
  const subscribe = useCallback(
    (listener: () => void) => {
      let unsubscribeShortcuts: (() => void) | null = null;
      const syncShortcutsSubscription = () => {
        const showing = showsWorkspaceShortcutBadges(useKeyboardShortcutsStore.getState());
        if (showing && !unsubscribeShortcuts) {
          unsubscribeShortcuts = stores.shortcutStore.subscribe(listener);
        } else if (!showing && unsubscribeShortcuts) {
          unsubscribeShortcuts();
          unsubscribeShortcuts = null;
        }
      };
      syncShortcutsSubscription();
      const unsubscribeKeyboard = useKeyboardShortcutsStore.subscribe((state, prevState) => {
        if (showsWorkspaceShortcutBadges(state) === showsWorkspaceShortcutBadges(prevState)) {
          return;
        }
        syncShortcutsSubscription();
        listener();
      });
      return () => {
        unsubscribeKeyboard();
        unsubscribeShortcuts?.();
      };
    },
    [stores],
  );
  const getSnapshot = useCallback(
    () =>
      showsWorkspaceShortcutBadges(useKeyboardShortcutsStore.getState())
        ? (stores.shortcutStore
            .getSnapshot()
            .shortcutModel.shortcutIndexByWorkspaceKey.get(workspaceKey) ?? null)
        : null,
    [stores, workspaceKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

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
