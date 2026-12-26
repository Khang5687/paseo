import {
  findPaneById,
  findPaneContainingTab,
  findTabById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { useChangedFileReaderStore } from "./store";

/**
 * Follows the window as it gains or loses the room for a file beside the chat, such as when an iPad
 * turns. The file he reads stays on screen: with no room it is the Diff tab, with room it stands
 * beside the chat again. It is one or the other, so the same file never shows twice.
 */
export function setChangedFileRoom(available: boolean): void {
  const reader = useChangedFileReaderStore.getState();
  if (reader.available === available) return;
  if (available) {
    reader.setAvailable(true);
    for (const workspaceKey of Object.keys(reader.diffTabByWorkspace)) moveBeside(workspaceKey);
    return;
  }
  for (const [workspaceKey, path] of Object.entries(reader.pathByWorkspace)) {
    moveToTab(workspaceKey, path);
  }
  reader.setAvailable(false);
}

function moveToTab(workspaceKey: string, path: string): void {
  const store = useWorkspaceLayoutStore.getState();
  const before = store.layoutByWorkspace[workspaceKey]?.root;
  if (!before) {
    // The chat is archived; a tab would save a new layout for it.
    useChangedFileReaderStore.getState().close(workspaceKey);
    return;
  }
  const tabId = store.openTab({
    workspaceKey,
    target: { kind: "working_diff", focusPath: path, focusRequestId: Date.now() },
    intent: "reveal",
  });
  if (!tabId) return;
  store.focusTab(workspaceKey, tabId);
  const after = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey].root;
  const pane = findPaneContainingTab(after, tabId);
  const reader = useChangedFileReaderStore.getState();
  reader.close(workspaceKey);
  reader.setDiffTab(workspaceKey, {
    tabId,
    wasOpen: findTabById(before, tabId) !== undefined,
    coveredTabId: (pane && findPaneById(before, pane.id)?.focusedTabId) ?? null,
  });
}

function moveBeside(workspaceKey: string): void {
  const reader = useChangedFileReaderStore.getState();
  const moved = reader.diffTabByWorkspace[workspaceKey];
  reader.setDiffTab(workspaceKey, null);
  const store = useWorkspaceLayoutStore.getState();
  const root = store.layoutByWorkspace[workspaceKey]?.root;
  const target = root && findTabById(root, moved.tabId)?.target;
  // Closed, or opened again as the full diff, while the window had no room.
  if (!root || target?.kind !== "working_diff" || !target.focusPath) return;
  if (findPaneContainingTab(root, moved.tabId)?.focusedTabId === moved.tabId) {
    const { coveredTabId } = moved;
    const uncovers =
      coveredTabId !== null && coveredTabId !== moved.tabId && findTabById(root, coveredTabId);
    if (uncovers) store.focusTab(workspaceKey, coveredTabId);
    // With nothing under it a tab of his own stays in front, and the file in it.
    else if (moved.wasOpen) return;
  }
  if (!moved.wasOpen) store.closeTab(workspaceKey, moved.tabId);
  reader.open(workspaceKey, target.focusPath);
}
