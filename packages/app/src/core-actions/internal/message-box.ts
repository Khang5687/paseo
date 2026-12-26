import { useRef } from "react";
import { type ActionDeclined, useActionHandler, useActionRegistry } from "@/actions";
import { isReturningFocus } from "@/keyboard/focus-return";
import {
  collectAllPanes,
  collectAllTabs,
  findPaneById,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-actions";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { PaneTabFocusHistory } from "@/stores/workspace-tab-focus-policy";
import { focusWithRetries } from "@/utils/web-focus";
import { buildWorkspaceTabPersistenceKey, type WorkspaceTabTarget } from "@/workspace-tabs/model";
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
): WorkspaceTabTarget | null {
  const targets = new Map(collectAllTabs(layout.root).map((tab) => [tab.tabId, tab.target]));
  const focused = findPaneById(layout.root, layout.focusedPaneId);
  if (focused?.focusedTabId && targets.get(focused.focusedTabId)?.kind === "browser") return null;
  const others = collectAllPanes(layout.root).filter((pane) => pane.id !== focused?.id);
  const panes = focused ? [focused, ...others] : others;
  const onScreen = panes.map((pane) => pane.focusedTabId);
  const lastUsed = panes.flatMap((pane) => (history[pane.id] ?? []).concat(pane.tabIds));
  for (const tabId of onScreen.concat(lastUsed)) {
    const target = tabId ? targets.get(tabId) : undefined;
    if (target?.kind === "agent" || target?.kind === "draft") return target;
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

  useActionHandler("paseo/message-input.focus", () => {
    // Focus that comes back by itself stays in the tab he is on.
    if (isAskingChat.current || isReturningFocus()) return DECLINED;
    const workspace = selectedWorkspace();
    const key = workspace && buildWorkspaceTabPersistenceKey(workspace);
    if (!workspace || !key) return DECLINED;
    const store = useWorkspaceLayoutStore.getState();
    const layout = store.layoutByWorkspace[key];
    const chat =
      layout && findChatToWriteIn(layout, store.paneTabFocusHistoryByWorkspace[key] ?? {});
    if (!chat) return DECLINED;
    navigateToWorkspace({
      serverId: workspace.serverId,
      workspaceId: workspace.workspaceId,
      target: chat,
    });
    let hasAnswered = false;
    focusWithRetries({
      deferInitialAttempt: true,
      focus: () => {
        isAskingChat.current = true;
        try {
          hasAnswered = actions.dispatch("paseo/message-input.focus");
        } finally {
          isAskingChat.current = false;
        }
      },
      isFocused: () => hasAnswered,
    });
  });
}
