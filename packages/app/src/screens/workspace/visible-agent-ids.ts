import { useRef } from "react";
import {
  collectAllPanes,
  collectAllTabs,
  findPaneById,
  selectExplorerSidebarPaneId,
  type WorkspaceLayout,
  type WorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey, type WorkspaceTab } from "@/workspace-tabs/model";
import { deriveWorkspacePaneState } from "./workspace-pane-state";

export function selectVisibleAgentIds(input: {
  layout: WorkspaceLayout | null;
  tabs: WorkspaceTab[];
  routeFocused: boolean;
  focusedPaneOnly: boolean;
  explorerPaneId?: string | null;
  explorerVisible?: boolean;
}): string[] {
  if (!input.routeFocused || !input.layout) {
    return [];
  }
  const mainPanes = collectAllPanes(input.layout.root).filter(
    (pane) =>
      pane.id !== input.explorerPaneId &&
      (!input.focusedPaneOnly || pane.id === input.layout?.focusedPaneId),
  );
  // A phone's Explorer is an overlay over a pane that stays hidden in the layout, so
  // `explorerVisible`, not the pane, says whether it is on screen.
  const explorer = findPaneById(input.layout.root, input.explorerPaneId);
  const explorerShown = input.explorerVisible ?? explorer?.hidden !== true;
  const panes = explorer && explorerShown ? [...mainPanes, explorer] : mainPanes;

  const targets = panes.flatMap((pane) => {
    const target = deriveWorkspacePaneState({ pane, tabs: input.tabs }).activeTab?.descriptor
      .target;
    return target ? [target] : [];
  });
  return [
    ...new Set(targets.flatMap((target) => (target.kind === "agent" ? [target.agentId] : []))),
  ].sort();
}

/** The same for the workspace that is open, read from its layout. */
export function selectOpenWorkspaceAgentIds(
  state: WorkspaceLayoutStore,
  workspace: { serverId: string; workspaceId: string },
  { focusedPaneOnly }: { focusedPaneOnly: boolean },
): string[] {
  const key = buildWorkspaceTabPersistenceKey(workspace);
  const layout = key ? state.layoutByWorkspace[key] : undefined;
  if (!key || !layout) return [];
  return selectVisibleAgentIds({
    layout,
    tabs: collectAllTabs(layout.root),
    routeFocused: true,
    focusedPaneOnly,
    explorerPaneId: selectExplorerSidebarPaneId(state, key),
    explorerVisible: focusedPaneOnly ? false : undefined,
  });
}

export function useVisibleAgentIds(input: {
  layout: WorkspaceLayout | null;
  tabs: WorkspaceTab[];
  routeFocused: boolean;
  focusedPaneOnly: boolean;
  explorerPaneId?: string | null;
  explorerVisible?: boolean;
}): string[] {
  const nextAgentIds = selectVisibleAgentIds(input);
  const stableAgentIds = useRef<string[]>([]);
  if (
    stableAgentIds.current.length !== nextAgentIds.length ||
    stableAgentIds.current.some((agentId, index) => agentId !== nextAgentIds[index])
  ) {
    stableAgentIds.current = nextAgentIds;
  }
  return stableAgentIds.current;
}
