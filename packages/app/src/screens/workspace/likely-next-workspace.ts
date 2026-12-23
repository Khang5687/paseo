import type { WorkspaceDescriptor } from "@/stores/session-store";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";
import { WORKSPACE_DECK_INACTIVE_TTL_MS } from "./workspace-deck-retention";

type WaitingWorkspace = Pick<
  WorkspaceDescriptor,
  "status" | "statusEnteredAt" | "archivingAt" | "background"
>;

/** A workspace in one of these waits for the user, and leaves it once the user has seen it. */
const WAITING: Partial<Record<WaitingWorkspace["status"], true>> = {
  needs_input: true,
  failed: true,
  attention: true,
};

/** The workspace that most recently finished or asked something, out of those not on hold. */
export function pickLikelyNextWorkspace(input: {
  sessions: Readonly<Record<string, { workspaces: ReadonlyMap<string, WaitingWorkspace> }>>;
  /** Whether building this one ahead shows more than an empty screen. */
  canBuild: (workspace: WorkspaceRef) => boolean;
}): WorkspaceRef | null {
  const waiting: { workspace: WorkspaceRef; since: number }[] = [];
  for (const [serverId, session] of Object.entries(input.sessions)) {
    for (const [workspaceId, workspace] of session.workspaces) {
      if (!WAITING[workspace.status] || !workspace.statusEnteredAt) continue;
      if (workspace.archivingAt || workspace.background) continue;
      waiting.push({
        workspace: workspaceRef(serverId, workspaceId),
        since: workspace.statusEnteredAt.getTime(),
      });
    }
  }
  waiting.sort((left, right) => right.since - left.since);
  return waiting.find(({ workspace }) => input.canBuild(workspace))?.workspace ?? null;
}

type Cancel = () => void;

export interface LikelyNextBuilder {
  /** The workspace list came on screen, or left it. */
  setListOpen(open: boolean): void;
  /** Something the user does goes first: stops a build that is not done yet. */
  interrupt(): void;
  /** What was shown last is on the deck, with nothing left to build. */
  finished(): void;
  /** The user opened this workspace. */
  opened(workspace: WorkspaceRef | null): void;
  /** Gives the memory back, and builds nothing more when the device is short of it. */
  drop(input: { isShort: boolean }): void;
  dispose(): void;
}

/**
 * Builds one workspace the user is likely to open next, hidden, while the workspace list is on
 * screen and nothing else happens. The guess is made once per quiet moment and the old one leaves
 * the deck first, so there is never more than one.
 */
export function createLikelyNextBuilder(deps: {
  pick: () => WorkspaceRef | null;
  /** Reads what the workspace shows from the device, so the build has it. */
  prepare: (workspace: WorkspaceRef) => Promise<void>;
  show: (workspace: WorkspaceRef | null) => void;
  /** Calls `step` once the app has been idle for a moment. */
  whenQuiet: (step: () => void) => Cancel;
}): LikelyNextBuilder {
  let listOpen = false;
  let shown: WorkspaceRef | null = null;
  let isBuilt = false;
  let isMemoryShort = false;
  let cancelPending: Cancel | null = null;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function show(workspace: WorkspaceRef | null): void {
    clearTimeout(expiry);
    if (shown === workspace) return;
    shown = workspace;
    isBuilt = false;
    deps.show(workspace);
  }

  function stop(): void {
    cancelPending?.();
    cancelPending = null;
    if (!isBuilt) show(null);
  }

  function buildWhenQuiet(): void {
    if (!listOpen || isMemoryShort) return;
    let isCancelled = false;
    const cancelWait = deps.whenQuiet(() => {
      const workspace = deps.pick();
      if (workspace === shown) return;
      show(null);
      if (!workspace) return;
      const build = () => {
        if (!isCancelled) show(workspace);
      };
      void deps.prepare(workspace).then(build, () => undefined);
    });
    cancelPending = () => {
      isCancelled = true;
      cancelWait();
    };
  }

  function clear(): void {
    stop();
    show(null);
  }

  return {
    setListOpen(open) {
      listOpen = open;
      stop();
      buildWhenQuiet();
    },
    interrupt() {
      stop();
      buildWhenQuiet();
    },
    finished() {
      if (!shown || isBuilt) return;
      isBuilt = true;
      expiry = setTimeout(clear, WORKSPACE_DECK_INACTIVE_TTL_MS);
    },
    opened(workspace) {
      if (workspace === shown) show(null);
      else stop();
    },
    drop({ isShort }) {
      isMemoryShort ||= isShort;
      clear();
    },
    dispose: clear,
  };
}
