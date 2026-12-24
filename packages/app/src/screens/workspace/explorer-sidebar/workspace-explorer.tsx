import { memo, useMemo, type ReactNode } from "react";
import { ChangedFileReader } from "@/changed-file-reader/panel";
import { useChangedFileBeside } from "@/changed-file-reader/store";
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePanelStore } from "@/stores/panel-store";
import { AfterWorkspaceSwitch } from "@/mobile-panels/switch-cover";
import type { WorkspaceLayoutTabs } from "@/screens/workspace/workspace-selectors";
import {
  findPaneById,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { useWorkspaceRef } from "@/workspace/context";
import { ExplorerSidebarDock } from "./dock";
import { ExplorerFrame } from "./frame";

export interface WorkspaceExplorerProps {
  /** The screen is focused. */
  isFocused: boolean;
  /** The screen is focused and its panes are not hidden behind a route gate. */
  isPaneFocused: boolean;
  paneFocusSuspended: boolean;
  /** The screen's one read of the layout, so the Explorer pane and its tabs cannot disagree. */
  layoutTabs: WorkspaceLayoutTabs;
  /** The Explorer's slot from `useWorkspaceExplorerControls`. */
  headerAction: ReactNode;
}

/**
 * The enclosing workspace's Explorer: its Explorer pane in a sidebar or, on compact, a drawer. A
 * changed file read beside the chat takes its place, also in a workspace with no Explorer pane.
 */
export const WorkspaceExplorer = memo(function WorkspaceExplorer({
  isFocused,
  isPaneFocused,
  paneFocusSuspended,
  layoutTabs,
  headerAction,
}: WorkspaceExplorerProps) {
  const workspace = useWorkspaceRef();
  const { key: workspaceKey } = workspace;
  const isCompact = useIsCompactFormFactor();
  const requested = usePanelStore((state) => state.mobilePanel.target === "file-explorer");
  const { workspaceLayout: layout, uiTabs } = layoutTabs;
  const paneId = useWorkspaceLayoutStore((state) =>
    selectExplorerSidebarPaneId(state, workspaceKey),
  );
  const pane = useMemo(
    () => (layout && paneId ? findPaneById(layout.root, paneId) : null),
    [layout, paneId],
  );
  const changedFilePath = useChangedFileBeside(workspaceKey);
  const reader = useMemo(
    () =>
      changedFilePath === null ? null : (
        <ChangedFileReader workspace={workspace} path={changedFilePath} />
      ),
    [changedFilePath, workspace],
  );
  const content =
    pane || reader ? (
      <ExplorerFrame
        serverId={workspace.serverId}
        isWorkspaceActive={isFocused}
        persistenceKey={workspaceKey}
        reader={reader}
      >
        {pane ? (
          <ExplorerSidebarDock
            key={workspaceKey}
            pane={pane}
            uiTabs={uiTabs}
            isWorkspaceFocused={isPaneFocused}
            paneFocusSuspended={paneFocusSuspended}
            headerAction={headerAction}
          />
        ) : null}
      </ExplorerFrame>
    ) : null;
  // Old elements still read the new workspace context. Give each drawer its own mount gate.
  return (
    <AfterWorkspaceSwitch key={workspaceKey} needed={!isCompact || requested}>
      {content}
    </AfterWorkspaceSwitch>
  );
});
