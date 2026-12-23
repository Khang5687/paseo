import {
  startTransition,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { subscribeNativeUserActivity } from "@/hooks/native-user-activity";
import { SettledPanelContext } from "@/mobile-panels/settled-panel";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { registerBeforeNavigateToWorkspaceListener } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { WorkspaceRef } from "@/workspace/ref";
import { createLikelyNextBuilder, pickLikelyNextWorkspace } from "./likely-next-workspace";
import { selectVisibleAgentIds } from "./visible-agent-ids";
import { subscribeWorkspaceDeckMemory } from "./workspace-deck-memory";

/** The list's own rows and its slide come first. */
const QUIET_MS = 600;

function whenQuiet(step: () => void): () => void {
  let idle: number | undefined;
  const timer = setTimeout(() => {
    idle = requestIdleCallback(step);
  }, QUIET_MS);
  return () => {
    clearTimeout(timer);
    if (idle !== undefined) cancelIdleCallback(idle);
  };
}

/** The chats a phone would show for this workspace. None: it was never opened on this device. */
function savedAgentIds({ key }: WorkspaceRef): string[] {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[key] ?? null;
  return selectVisibleAgentIds({
    layout,
    tabs: layout ? collectAllTabs(layout.root) : [],
    routeFocused: true,
    focusedPaneOnly: true,
    explorerVisible: false,
  });
}

async function prepare(workspace: WorkspaceRef): Promise<void> {
  const runtime = getHostRuntimeStore();
  await Promise.all(
    savedAgentIds(workspace).map((agentId) =>
      runtime.prepareAgentTimeline(workspace.serverId, agentId),
    ),
  );
}

/**
 * The workspace the deck builds ahead, hidden, on a phone whose workspace list is open: opening it
 * then only reveals it. It is not open in any other sense. Nothing marks it as seen, tells the host
 * about it, or gives it focus, because all of that follows the deck's active workspace.
 *
 * It is laid out unseen until the app is quiet again: a chat's list places its rows only then, and
 * without them opening the chat would start with a loading state.
 */
export function useLikelyNextWorkspace(input: {
  isEnabled: boolean;
  activeSelection: WorkspaceRef | null;
  /** The keys of the workspaces the deck keeps anyway. */
  retainedKeys: ReadonlySet<string>;
}): { workspace: WorkspaceRef; isLaidOut: boolean } | null {
  const { activeSelection, isEnabled } = input;
  const settledPanel = useContext(SettledPanelContext);
  const [likelyNext, setLikelyNext] = useState<WorkspaceRef | null>(null);
  const [placed, setPlaced] = useState<WorkspaceRef | null>(null);
  const retainedKeys = useRef(input.retainedKeys);
  const [builder] = useState(() =>
    createLikelyNextBuilder({
      pick: () =>
        pickLikelyNextWorkspace({
          sessions: useSessionStore.getState().sessions,
          canBuild: (workspace) =>
            !retainedKeys.current.has(workspace.key) && savedAgentIds(workspace).length > 0,
        }),
      prepare,
      show(workspace) {
        // In slices between frames, and given up when the user does something.
        if (workspace) startTransition(() => setLikelyNext(workspace));
        else setLikelyNext(null);
      },
      whenQuiet,
    }),
  );

  useLayoutEffect(() => {
    retainedKeys.current = input.retainedKeys;
  }, [input.retainedKeys]);
  useLayoutEffect(() => {
    if (likelyNext) builder.finished();
  }, [builder, likelyNext]);
  useEffect(() => {
    if (likelyNext) return whenQuiet(() => setPlaced(likelyNext));
  }, [likelyNext]);
  useLayoutEffect(() => builder.opened(activeSelection), [builder, activeSelection]);

  useEffect(() => {
    if (!isEnabled) return;
    const followPanel = () => builder.setListOpen(settledPanel.getState().target === "agent-list");
    followPanel();
    const stops = [
      settledPanel.subscribe(followPanel),
      subscribeNativeUserActivity(builder.interrupt),
      registerBeforeNavigateToWorkspaceListener(() => builder.setListOpen(false)),
      subscribeWorkspaceDeckMemory(builder.drop),
    ];
    return () => {
      for (const stop of stops) stop();
      builder.dispose();
    };
  }, [builder, isEnabled, settledPanel]);

  return useMemo(
    () => likelyNext && { workspace: likelyNext, isLaidOut: placed !== likelyNext },
    [likelyNext, placed],
  );
}
