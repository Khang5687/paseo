import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  useGetIsWorkspaceSwitchActive,
  useRunAfterWorkspaceSwitch,
} from "@/mobile-panels/switch-cover";
import {
  useWorkspaceScreenModel,
  WorkspaceProvider,
  WorkspaceScreenModelProvider,
} from "@/workspace/context";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceScreenModel } from "@/workspace/screen-model";

// A switch ends one frame after the chat is handed over. A slow phone still draws it then, so the
// old drawer goes this much later.
const LET_GO_DELAY_MS = 500;

interface Drawer {
  workspace: WorkspaceRef;
  model: WorkspaceScreenModel;
  content: ReactNode;
}

/** The drawer of the workspace a switch left, as it was last drawn. Null after any other change. */
function useDrawerBefore(current: Drawer): Drawer | null {
  // The compiler may not cache what is read from the ref.
  "use no memo";

  const getIsActive = useGetIsWorkspaceSwitchActive();
  const drawn = useRef<{ current: Drawer; before: Drawer | null }>({ current, before: null });
  const { current: last, before: kept } = drawn.current;
  let before = kept;
  if (last.workspace !== current.workspace) before = getIsActive() ? last : null;
  useLayoutEffect(() => {
    drawn.current = { current, before };
  });
  return before;
}

/**
 * A closed drawer that stays out of a compact native workspace switch at both ends: the drawer of
 * the workspace he leaves is let go, and the one of the workspace he opens is built, once the
 * switch has ended. Letting go of the old one in the tap would hold up the chat he opens. `needed`
 * builds the new one and lets go of the old one regardless.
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
  const getIsActive = useGetIsWorkspaceSwitchActive();
  const runAfterSwitch = useRunAfterWorkspaceSwitch();
  const [isBuilt, setIsBuilt] = useState(() => !getIsActive());
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const callOff = runAfterSwitch(() => {
      if (isLeaving) timer = setTimeout(() => setIsBuilt(false), LET_GO_DELAY_MS);
      else setIsBuilt(true);
    });
    return () => {
      callOff();
      clearTimeout(timer);
    };
  }, [isLeaving, runAfterSwitch]);
  const isShown = isLeaving ? isBuilt && !needed : isBuilt || needed;
  return isShown ? children : null;
}
