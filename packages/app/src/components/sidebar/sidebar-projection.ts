import type { TFunction } from "i18next";
import { buildStatusGroups } from "@/hooks/sidebar-status-view-model";
import { sortUngroupedWorkspaces } from "@/hooks/sidebar-ungrouped-view-model";
import {
  splitPinnedSidebarGroups,
  type PinnedSidebarGroups,
  type PinnedSidebarKeys,
} from "@/hooks/use-sidebar-pins";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import {
  resolveSidebarProjectIconTargets,
  type SidebarProjectIconTarget,
} from "@/utils/sidebar-project-row-model";
import {
  buildSidebarShortcutSections,
  type SidebarShortcutModel,
  type SidebarShortcutSection,
} from "@/utils/sidebar-shortcuts";
import { statusWorkspaceGroups, type SidebarWorkspaceGroup } from "./sidebar-labels";
import {
  createWorkspaceRowNester,
  inheritParentPins,
  splitThreadHeads,
  type WorkspaceRowNester,
} from "./workspace-nesting";
import { resolveUngroupedSortForHosts, type SidebarSort } from "./sidebar-sort";

const UNGROUPED_GROUP_KEY = "all";
/** The project-mode group of workspaces that belong to no project. Folds like any group. */
export const NO_PROJECT_GROUP_KEY = "no-project";
const EMPTY_WORKSPACE_GROUPS: SidebarWorkspaceGroup[] = [];
const EMPTY_PARENT_KEYS: ReadonlyMap<string, string> = new Map();
const EMPTY_EXPANDED_THREADS: ReadonlySet<string> = new Set();

/** Fork: where subagent workspace rows sit under their parent rows. */
export interface SidebarNesting {
  /** Indent level of each subagent workspace row nested under its parent; top-level rows absent. */
  nestingDepthByWorkspaceKey: ReadonlyMap<string, number>;
  /** Subagent workspace rows under each thread row, shown or folded; childless rows absent. */
  childWorkspaceCountByWorkspaceKey: ReadonlyMap<string, number>;
}

/** Fork: what nesting reads. Without it no row nests. */
export interface SidebarNestingInput {
  /** Child workspaceKey -> parent workspaceKey for subagent workspaces. */
  parentKeyByWorkspaceKey: ReadonlyMap<string, string>;
  /** Threads whose child rows the user unfolded; every other thread shows them folded. */
  expandedThreadKeys: ReadonlySet<string>;
}

export interface SidebarStructuralProjection extends SidebarNesting {
  pinnedGroups: PinnedSidebarGroups;
  projectIconTargets: SidebarProjectIconTarget[];
  /** Pinned keys plus every visible child row that follows its pinned parent into Pinned. */
  pinnedKeys: PinnedSidebarKeys;
}

export interface SidebarProjection extends SidebarNesting {
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  /**
   * The project icons this projection needs fetched, keyed by `projectViewKey` — one per project,
   * whatever the mode groups by. It sits here rather than beside `useProjectIcons` in the list
   * because it is the same `projects` the rows above are projected from: a mode that renders a
   * row can only ever ask for an icon this list already covers. It used to be derived in the
   * list, under a `groupMode === "status"` gate written when status was the only mode that put
   * icons on rows.
   */
  projectIconTargets: SidebarProjectIconTarget[];
  shortcutModel: SidebarShortcutModel;
}

export interface SidebarProjectionInput extends SidebarNestingInput {
  projects: SidebarProjectEntry[];
  unownedWorkspaces: SidebarWorkspacePlacement[];
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  groupMode: SidebarGroupMode;
  workspaceSort: SidebarSort;
  /** False when a host predates the Created and Last prompt times. */
  workspaceSortSupported: boolean;
  pinnedCollapsed: boolean;
  /** The Workspaces section is folded to its header, so none of its rows are reachable. */
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  t: TFunction;
}

function nesterFor(nesting: Partial<SidebarNestingInput> | undefined): WorkspaceRowNester {
  return createWorkspaceRowNester(
    nesting?.parentKeyByWorkspaceKey ?? EMPTY_PARENT_KEYS,
    nesting?.expandedThreadKeys ?? EMPTY_EXPANDED_THREADS,
  );
}

export function buildSidebarStructuralProjection(
  input: {
    projects: SidebarProjectEntry[];
    unownedWorkspaces: SidebarWorkspacePlacement[];
    pinnedKeys: PinnedSidebarKeys;
    pinnedWorkspaceOrder: string[];
    /** Project rows nest only in project mode; pinned rows nest in every mode. */
    groupMode?: SidebarGroupMode;
  } & Partial<SidebarNestingInput>,
): SidebarStructuralProjection {
  const parentKeyByWorkspaceKey = input.parentKeyByWorkspaceKey ?? EMPTY_PARENT_KEYS;
  const visibleWorkspaceKeys = new Set([
    ...input.projects.flatMap((project) =>
      project.workspaces.map((workspace) => workspace.workspaceKey),
    ),
    ...input.unownedWorkspaces.map((workspace) => workspace.workspaceKey),
  ]);
  const pinnedWorkspaceKeys = inheritParentPins({
    pinnedWorkspaceKeys: input.pinnedKeys.pinnedWorkspaceKeys,
    visibleWorkspaceKeys,
    parentKeyByWorkspaceKey,
  });
  const pinnedKeys =
    pinnedWorkspaceKeys === input.pinnedKeys.pinnedWorkspaceKeys
      ? input.pinnedKeys
      : { ...input.pinnedKeys, pinnedWorkspaceKeys };
  const pinned = splitPinnedSidebarGroups({
    projects: input.projects,
    unownedWorkspaces: input.unownedWorkspaces,
    keys: pinnedKeys,
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
  });
  // Each mode nests only the lists it renders, so the depth map describes the rows on screen.
  const nester = nesterFor(input);
  let unpinnedProjects = pinned.unpinnedProjects;
  let unpinnedUnownedWorkspaces = pinned.unpinnedUnownedWorkspaces;
  if (input.groupMode === "project") {
    unpinnedProjects = unpinnedProjects.map((project) => {
      const workspaces = nester.nest(project.workspaces);
      return workspaces === project.workspaces ? project : { ...project, workspaces };
    });
    unpinnedUnownedWorkspaces = nester.nest(unpinnedUnownedWorkspaces);
  }
  const pinnedChats = nester.nest(pinned.pinnedChats);
  return {
    pinnedGroups:
      pinnedChats === pinned.pinnedChats &&
      unpinnedProjects === pinned.unpinnedProjects &&
      unpinnedUnownedWorkspaces === pinned.unpinnedUnownedWorkspaces
        ? pinned
        : { pinnedChats, unpinnedProjects, unpinnedUnownedWorkspaces },
    projectIconTargets: resolveSidebarProjectIconTargets(input.projects),
    pinnedKeys,
    nestingDepthByWorkspaceKey: nester.depthByWorkspaceKey,
    childWorkspaceCountByWorkspaceKey: nester.childCountByWorkspaceKey,
  };
}

export function buildSidebarWorkspaceGroups(
  input: {
    groupMode: SidebarGroupMode;
    pinnedKeys: PinnedSidebarKeys;
    workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
    projectNamesByViewKey: Map<string, string>;
    workspaceSort: SidebarSort;
    workspaceSortSupported: boolean;
    t: TFunction;
    /** Fork: nests each group's rows; its depth maps then describe them. */
    nester?: WorkspaceRowNester;
  } & Partial<SidebarNestingInput>,
): SidebarWorkspaceGroup[] {
  if (input.groupMode === "project") {
    return EMPTY_WORKSPACE_GROUPS;
  }
  const pinnedWorkspaceKeys = new Set(input.pinnedKeys.pinnedWorkspaceKeys);
  const listedWorkspaces = Array.from(input.workspaceEntriesByKey.values()).filter(
    (workspace) => !pinnedWorkspaceKeys.has(workspace.workspaceKey),
  );
  // One switch decides both what the list groups by and what the keyboard shortcuts walk, so the
  // two cannot disagree and a new grouping mode is a compile error here rather than a silent
  // fall-through to the project rows. Status groups sort only thread heads; a child row follows
  // its parent into the parent's group, the same place it has in project mode.
  const threads = splitThreadHeads(
    listedWorkspaces,
    input.parentKeyByWorkspaceKey ?? EMPTY_PARENT_KEYS,
  );
  const workspaceGroups = buildWorkspaceGroups(input, threads.heads);
  const nester = input.nester ?? nesterFor(input);
  // The groups were built just above, so nesting their rows in place shares nothing.
  for (const group of workspaceGroups) {
    group.rows = nester.nest([...group.rows, ...threads.childrenOf(group.rows)]);
  }
  return workspaceGroups;
}

export function buildSidebarShortcutModel(input: {
  groupMode: SidebarGroupMode;
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  pinnedCollapsed: boolean;
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
}): SidebarShortcutModel {
  const sections: SidebarShortcutSection[] = [];
  if (!input.pinnedCollapsed) {
    sections.push({ workspaces: input.pinnedGroups.pinnedChats });
  }
  // Nothing under a folded Workspaces header is on screen to walk to.
  if (!input.workspacesCollapsed) {
    sections.push(...workspaceSections(input, input.pinnedGroups, input.workspaceGroups));
  }
  return buildSidebarShortcutSections({ sections });
}

/** Merges the depth maps of the structural and grouped nesting; each mode fills only one. */
export function mergeSidebarNesting(first: SidebarNesting, second: SidebarNesting): SidebarNesting {
  if (
    second.nestingDepthByWorkspaceKey.size === 0 &&
    second.childWorkspaceCountByWorkspaceKey.size === 0
  ) {
    return first;
  }
  if (
    first.nestingDepthByWorkspaceKey.size === 0 &&
    first.childWorkspaceCountByWorkspaceKey.size === 0
  ) {
    return second;
  }
  return {
    nestingDepthByWorkspaceKey: new Map([
      ...first.nestingDepthByWorkspaceKey,
      ...second.nestingDepthByWorkspaceKey,
    ]),
    childWorkspaceCountByWorkspaceKey: new Map([
      ...first.childWorkspaceCountByWorkspaceKey,
      ...second.childWorkspaceCountByWorkspaceKey,
    ]),
  };
}

export function buildSidebarProjection(input: SidebarProjectionInput): SidebarProjection {
  const structural = buildSidebarStructuralProjection(input);
  const groupNester = nesterFor(input);
  const workspaceGroups = buildSidebarWorkspaceGroups({
    ...input,
    pinnedKeys: structural.pinnedKeys,
    nester: groupNester,
  });
  const shortcutModel = buildSidebarShortcutModel({
    groupMode: input.groupMode,
    pinnedGroups: structural.pinnedGroups,
    workspaceGroups,
    pinnedCollapsed: input.pinnedCollapsed,
    workspacesCollapsed: input.workspacesCollapsed,
    collapsedProjectKeys: input.collapsedProjectKeys,
    collapsedWorkspaceGroupKeys: input.collapsedWorkspaceGroupKeys,
  });
  const nesting = mergeSidebarNesting(structural, {
    nestingDepthByWorkspaceKey: groupNester.depthByWorkspaceKey,
    childWorkspaceCountByWorkspaceKey: groupNester.childCountByWorkspaceKey,
  });

  return {
    pinnedGroups: structural.pinnedGroups,
    workspaceGroups,
    projectIconTargets: structural.projectIconTargets,
    shortcutModel,
    nestingDepthByWorkspaceKey: nesting.nestingDepthByWorkspaceKey,
    childWorkspaceCountByWorkspaceKey: nesting.childWorkspaceCountByWorkspaceKey,
  };
}

function workspaceSections(
  input: {
    groupMode: SidebarGroupMode;
    collapsedProjectKeys: ReadonlySet<string>;
    collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  },
  pinnedGroups: PinnedSidebarGroups,
  workspaceGroups: SidebarWorkspaceGroup[],
): SidebarShortcutSection[] {
  if (input.groupMode === "project") {
    const projectSections = pinnedGroups.unpinnedProjects.map((project) => ({
      workspaces: project.workspaces,
      collapsed: input.collapsedProjectKeys.has(project.viewKey),
    }));
    if (pinnedGroups.unpinnedUnownedWorkspaces.length === 0) {
      return projectSections;
    }
    // The No project group sits above the projects, so its rows take the first numbers.
    const noProjectSection = {
      workspaces: pinnedGroups.unpinnedUnownedWorkspaces,
      collapsed: input.collapsedWorkspaceGroupKeys.has(NO_PROJECT_GROUP_KEY),
    };
    return [noProjectSection, ...projectSections];
  }
  return workspaceGroups.map((group) => ({
    workspaces: group.rows,
    // A headerless group has no control to collapse it.
    collapsed: group.leading !== null && input.collapsedWorkspaceGroupKeys.has(group.key),
  }));
}

/**
 * Project mode keeps its project headers and groups nothing; status mode groups the rows; no
 * grouping puts every row in one group that has no header.
 */
function buildWorkspaceGroups(
  input: {
    groupMode: SidebarGroupMode;
    projectNamesByViewKey: Map<string, string>;
    workspaceSort: SidebarSort;
    workspaceSortSupported: boolean;
    t: TFunction;
  },
  unpinnedWorkspaces: SidebarWorkspaceEntry[],
): SidebarWorkspaceGroup[] {
  switch (input.groupMode) {
    case "project":
      return EMPTY_WORKSPACE_GROUPS;
    case "status":
      return statusWorkspaceGroups(
        buildStatusGroups(unpinnedWorkspaces, input.projectNamesByViewKey, input.t),
      );
    case "none":
      return unpinnedWorkspaces.length === 0
        ? EMPTY_WORKSPACE_GROUPS
        : [
            {
              key: UNGROUPED_GROUP_KEY,
              label: "",
              rows: sortUngroupedWorkspaces(
                unpinnedWorkspaces,
                resolveUngroupedSortForHosts(input.workspaceSort, input.workspaceSortSupported),
                input.projectNamesByViewKey,
              ),
              leading: null,
            },
          ];
  }
}
