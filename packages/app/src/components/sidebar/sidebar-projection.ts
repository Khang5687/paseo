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
import { createWorkspaceRowNester, inheritParentPins, splitThreadHeads } from "./workspace-nesting";
import { resolveUngroupedSortForHosts, type SidebarSort } from "./sidebar-sort";

const UNGROUPED_GROUP_KEY = "all";

export interface SidebarProjection {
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
  /** Indent level of each subagent workspace row nested under its parent; top-level rows absent. */
  nestingDepthByWorkspaceKey: ReadonlyMap<string, number>;
  /** Subagent workspace rows under each thread row, shown or folded; childless rows absent. */
  childWorkspaceCountByWorkspaceKey: ReadonlyMap<string, number>;
}

export interface SidebarProjectionInput {
  projects: SidebarProjectEntry[];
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
  /** Child workspaceKey -> parent workspaceKey for subagent workspaces. */
  parentKeyByWorkspaceKey: ReadonlyMap<string, string>;
  /** Threads whose child rows the user unfolded; every other thread shows them folded. */
  expandedThreadKeys: ReadonlySet<string>;
  t: TFunction;
}

export function buildSidebarProjection(input: SidebarProjectionInput): SidebarProjection {
  const visibleWorkspaceKeys = new Set(
    input.projects.flatMap((project) =>
      project.workspaces.map((workspace) => workspace.workspaceKey),
    ),
  );
  const pinnedWorkspaceKeys = inheritParentPins({
    pinnedWorkspaceKeys: input.pinnedKeys.pinnedWorkspaceKeys,
    visibleWorkspaceKeys,
    parentKeyByWorkspaceKey: input.parentKeyByWorkspaceKey,
  });
  const pinned = splitPinnedSidebarGroups({
    projects: input.projects,
    keys: { ...input.pinnedKeys, pinnedWorkspaceKeys },
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
  });
  // Each mode nests only the lists it renders, so the depth map describes the rows on screen.
  const nester = createWorkspaceRowNester(input.parentKeyByWorkspaceKey, input.expandedThreadKeys);
  let unpinnedProjects = pinned.unpinnedProjects;
  if (input.groupMode === "project") {
    unpinnedProjects = unpinnedProjects.map((project) => {
      const workspaces = nester.nest(project.workspaces);
      return workspaces === project.workspaces ? project : { ...project, workspaces };
    });
  }
  const pinnedGroups: PinnedSidebarGroups = {
    pinnedChats: nester.nest(pinned.pinnedChats),
    unpinnedProjects,
  };
  const pinnedWorkspaceKeySet = new Set(pinnedWorkspaceKeys);
  const listedWorkspaces = Array.from(input.workspaceEntriesByKey.values()).filter(
    (workspace) => !pinnedWorkspaceKeySet.has(workspace.workspaceKey),
  );
  // One switch decides both what the list groups by and what the keyboard shortcuts walk, so the
  // two cannot disagree and a new grouping mode is a compile error here rather than a silent
  // fall-through to the project rows. Status groups sort only thread heads; a child row follows
  // its parent into the parent's group, the same place it has in project mode.
  const threads = splitThreadHeads(listedWorkspaces, input.parentKeyByWorkspaceKey);
  const workspaceGroups = buildWorkspaceGroups(input, threads.heads);
  // The groups were built just above, so nesting their rows in place shares nothing.
  for (const group of workspaceGroups) {
    group.rows = nester.nest([...group.rows, ...threads.childrenOf(group.rows)]);
  }

  const sections: SidebarShortcutSection[] = [];
  if (!input.pinnedCollapsed) {
    sections.push({ workspaces: pinnedGroups.pinnedChats });
  }
  // Nothing under a folded Workspaces header is on screen to walk to.
  if (!input.workspacesCollapsed) {
    sections.push(...workspaceSections(input, pinnedGroups, workspaceGroups));
  }

  return {
    pinnedGroups,
    workspaceGroups,
    projectIconTargets: resolveSidebarProjectIconTargets(input.projects),
    shortcutModel: buildSidebarShortcutSections({ sections }),
    nestingDepthByWorkspaceKey: nester.depthByWorkspaceKey,
    childWorkspaceCountByWorkspaceKey: nester.childCountByWorkspaceKey,
  };
}

function workspaceSections(
  input: SidebarProjectionInput,
  pinnedGroups: SidebarProjection["pinnedGroups"],
  workspaceGroups: SidebarWorkspaceGroup[],
): SidebarShortcutSection[] {
  if (input.groupMode === "project") {
    return pinnedGroups.unpinnedProjects.map((project) => ({
      workspaces: project.workspaces,
      collapsed: input.collapsedProjectKeys.has(project.viewKey),
    }));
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
  input: SidebarProjectionInput,
  unpinnedWorkspaces: SidebarWorkspaceEntry[],
): SidebarWorkspaceGroup[] {
  switch (input.groupMode) {
    case "project":
      return [];
    case "status":
      return statusWorkspaceGroups(
        buildStatusGroups(unpinnedWorkspaces, input.projectNamesByViewKey, input.t),
      );
    case "none":
      return unpinnedWorkspaces.length === 0
        ? []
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
