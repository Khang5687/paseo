import { useLayoutEffect, useMemo } from "react";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import type { ShellIntent, ShellStructuralLayout } from "@/shell-layout/types";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import { resolveContentArea } from "@/shell-layout/viewport-model";
import { useActiveWorkspaceRef } from "@/stores/navigation-active-workspace-store";
import { usePanelStore } from "@/stores/panel-store";
import { canReadChangedFileBeside, resolveChangedFileShellIntent } from "./layout";
import { useChangedFileBeside } from "./store";
import { setChangedFileRoom } from "./turn";

/** Tells the reader whether this window can show a file beside the chat. */
export function useChangedFileReaderAvailability(layout: ShellStructuralLayout): void {
  const { touchScreen, finePointer } = usePointerCapabilities();
  const available =
    layout.canDockSidebars &&
    canReadChangedFileBeside({
      viewportWidth: layout.viewport.width,
      touchScreen,
      finePointer,
      hasDivision: layout.division !== null,
    });
  useLayoutEffect(() => {
    setChangedFileRoom(available);
  }, [available]);
}

/**
 * Folds the chat list and claims the trailing region while the active workspace reads a changed
 * file. Both go back on their own when the file closes, the workspace changes or the window turns.
 */
export function useChangedFileShellIntent(intent: ShellIntent, enabled: boolean): ShellIntent {
  const workspace = useActiveWorkspaceRef();
  const workspaceKey = workspace?.key ?? null;
  const reading = useChangedFileBeside(enabled ? workspaceKey : null) !== null;
  // This intent is what the solver works from, so its layout is not there to read yet.
  const usableWidth = resolveContentArea(useViewportSnapshot()).width;
  const railShown = usePanelStore((state) => state.agentListFolded);

  useLayoutEffect(() => {
    if (!reading) return;
    const { foldAgentList, unfoldAgentList } = usePanelStore.getState();
    foldAgentList();
    return unfoldAgentList;
  }, [reading, workspaceKey]);

  return useMemo(
    () =>
      reading
        ? {
            ...intent,
            ...resolveChangedFileShellIntent({
              usableWidth,
              railShown,
              leadingPreferredWidth: intent.leadingPreferredWidth,
            }),
          }
        : intent,
    [intent, railShown, reading, usableWidth],
  );
}

/** Whether the project rail stands in for the folded chat list at the workspace's left edge. */
export function useFoldedRailShown(workspaceKey: string): boolean {
  const reading = useChangedFileBeside(workspaceKey) !== null;
  return usePanelStore(
    (state) => reading && state.agentListFolded && !state.desktop.focusModeEnabled,
  );
}
