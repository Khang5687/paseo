import { useRef } from "react";
import { type ActionDeclined, useActionHandler, useActionRegistry } from "@/actions";
import { isReturningFocus } from "@/keyboard/focus-return";
import {
  collectAllPanes,
  collectAllTabs,
  findPaneById,
  findPaneContainingTab,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-actions";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { PaneTabFocusHistory } from "@/stores/workspace-tab-focus-policy";
import { focusWithRetries } from "@/utils/web-focus";
import { buildWorkspaceTabPersistenceKey, type WorkspaceTab } from "@/workspace-tabs/model";
import type { AppShell } from "./app-shell-runs";

const DECLINED: ActionDeclined = { handled: false };

/**
 * The chat a tab without a message box sends him to: one he can see, else the one he used last,
 * in the pane he is in before the others. Null when the workspace has no chat open, or when he is
 * in a browser tab, whose address bar has this key.
 */
export function findChatToWriteIn(
  layout: Pick<WorkspaceLayout, "root" | "focusedPaneId">,
  history: PaneTabFocusHistory,
): WorkspaceTab | null {
  const tabs = new Map(collectAllTabs(layout.root).map((tab) => [tab.tabId, tab]));
  const focused = findPaneById(layout.root, layout.focusedPaneId);
  if (focused?.focusedTabId && tabs.get(focused.focusedTabId)?.target.kind === "browser")
    return null;
  const others = collectAllPanes(layout.root).filter((pane) => pane.id !== focused?.id);
  const panes = focused ? [focused, ...others] : others;
  const onScreen = panes.map((pane) => pane.focusedTabId);
  const lastUsed = panes.flatMap((pane) => (history[pane.id] ?? []).concat(pane.tabIds));
  for (const tabId of onScreen.concat(lastUsed)) {
    const tab = tabId ? tabs.get(tabId) : undefined;
    if (tab?.target.kind === "agent" || tab?.target.kind === "draft") return tab;
  }
  return null;
}

/**
 * "Focus message input" from a tab that has no message box: opens the workspace's chat and puts the
 * keyboard in its box. The open chat's own handler comes first. A handler and not a `run`, so an
 * open dialog or menu keeps the key.
 */
export function useGoToMessageBox({
  selectedWorkspace,
  navigateToWorkspace,
}: Pick<AppShell, "selectedWorkspace" | "navigateToWorkspace">): void {
  const actions = useActionRegistry();
  const isAskingChat = useRef(false);

  const findDestination = () => {
    // Focus that comes back by itself stays in the tab he is on.
    if (isAskingChat.current || isReturningFocus()) return null;
    const workspace = selectedWorkspace();
    const key = workspace && buildWorkspaceTabPersistenceKey(workspace);
    if (!workspace || !key) return null;
    const store = useWorkspaceLayoutStore.getState();
    const layout = store.layoutByWorkspace[key];
    const chat =
      layout && findChatToWriteIn(layout, store.paneTabFocusHistoryByWorkspace[key] ?? {});
    return chat ? { workspace, key, chat } : null;
  };

  const goToMessageBox = (): void | ActionDeclined => {
    const destination = findDestination();
    if (!destination) return DECLINED;
    const { workspace, key, chat } = destination;
    navigateToWorkspace({
      serverId: workspace.serverId,
      workspaceId: workspace.workspaceId,
      target: chat.target,
    });
    const isStillThere = () => {
      const now = selectedWorkspace();
      if (!now || buildWorkspaceTabPersistenceKey(now) !== key) return false;
      const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[key];
      return (
        !!layout && findPaneContainingTab(layout.root, chat.tabId)?.focusedTabId === chat.tabId
      );
    };
    let isDone = false;
    focusWithRetries({
      deferInitialAttempt: true,
      focus: () => {
        if (!isStillThere()) {
          isDone = true;
          return;
        }
        isAskingChat.current = true;
        try {
          isDone = actions.dispatch("paseo/message-input.focus");
        } finally {
          isAskingChat.current = false;
        }
      },
      isFocused: () => isDone,
    });
  };

  // Off when there is no chat to go to, so the key is free for another shortcut.
  useActionHandler("paseo/message-input.focus", goToMessageBox, {
    enabled: () => findDestination() !== null,
  });
}
