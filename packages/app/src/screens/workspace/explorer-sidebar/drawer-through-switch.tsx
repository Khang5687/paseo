import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import {
  useGetIsWorkspaceSwitchActive,
  useSubscribeToWorkspaceSwitchActivity,
} from "@/mobile-panels/switch-cover";
import {
  useWorkspaceScreenModel,
  WorkspaceProvider,
  WorkspaceScreenModelProvider,
} from "@/workspace/context";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceScreenModel } from "@/workspace/screen-model";

interface Drawer {
  workspace: WorkspaceRef;
  model: WorkspaceScreenModel;
  content: ReactNode;
}

/** The drawer of the workspace this screen showed before, as it was last drawn. */
function useDrawerBefore(current: Drawer): Drawer | null {
  // The compiler may not cache what is read from the ref.
  "use no memo";

  const drawn = useRef<{ current: Drawer; before: Drawer | null }>({ current, before: null });
  const { current: last, before: kept } = drawn.current;
  const before = last.workspace === current.workspace ? kept : last;
  useLayoutEffect(() => {
    drawn.current = { current, before };
  });
  return before;
}

/**
 * A closed drawer that stays out of a compact native workspace switch at both ends: the drawer of
 * the workspace he leaves is let go, and the one of the workspace he opens is built, once the
 * switch has ended. Letting go of the old one in the tap would hold up the chat he opens. `needed`
 * builds the new one regardless.
 */
export function DrawerThroughSwitch({
  workspace,
  needed,
  children,
}: {
  workspace: WorkspaceRef;
  needed: boolean;
  children: ReactNode;
}) {
  const model = useWorkspaceScreenModel();
  const current: Drawer = { workspace, model, content: children };
  const before = useDrawerBefore(current);
  const drawers = before ? [before, current] : [current];
  // Each drawer has its own key and its own workspace around it: an old element would otherwise
  // read the new workspace.
  return drawers.map((drawer) => (
    <WorkspaceProvider key={drawer.workspace.key} workspace={drawer.workspace}>
      <WorkspaceScreenModelProvider model={drawer.model}>
        <DrawerMount isLeaving={drawer === before} needed={needed}>
          {drawer.content}
        </DrawerMount>
      </WorkspaceScreenModelProvider>
    </WorkspaceProvider>
  ));
}

function DrawerMount({
  isLeaving,
  needed,
  children,
}: {
  isLeaving: boolean;
  needed: boolean;
  children: ReactNode;
}) {
  const subscribe = useSubscribeToWorkspaceSwitchActivity();
  const getIsActive = useGetIsWorkspaceSwitchActive();
  const settledRef = useRef(false);
  const getIsShown = useCallback(() => {
    const isActive = getIsActive();
    if (isLeaving) settledRef.current &&= isActive;
    else settledRef.current ||= !isActive;
    return settledRef.current;
  }, [getIsActive, isLeaving]);
  const isShown = useSyncExternalStore(subscribe, getIsShown, getIsShown);
  return isShown || (needed && !isLeaving) ? children : null;
}
