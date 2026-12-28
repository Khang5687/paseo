import type { SidebarStatusWorkspacePlacement } from "@/hooks/sidebar-workspaces-view-model";

export interface JumpTarget {
  serverId: string;
  workspaceId: string;
}

export interface WaitingWorkspace extends JumpTarget {
  /** It waits only for C-number commands to be run. */
  commandsOnly: boolean;
}

function sameTarget(left: JumpTarget, right: JumpTarget): boolean {
  return left.serverId === right.serverId && left.workspaceId === right.workspaceId;
}

/** Every workspace waiting on you, the one that has waited longest first. */
export function resolveWaitingWorkspaces(
  entries: Iterable<
    Pick<
      SidebarStatusWorkspacePlacement,
      "serverId" | "workspaceId" | "statusBucket" | "statusEnteredAt" | "commandsOnly"
    >
  >,
): WaitingWorkspace[] {
  const waiting = [...entries].filter((entry) => entry.statusBucket === "needs_input");
  waiting.sort(
    (left, right) =>
      (left.statusEnteredAt?.getTime() ?? Number.MAX_SAFE_INTEGER) -
      (right.statusEnteredAt?.getTime() ?? Number.MAX_SAFE_INTEGER),
  );
  return waiting.map((entry) => ({
    serverId: entry.serverId,
    workspaceId: entry.workspaceId,
    commandsOnly: entry.commandsOnly === true,
  }));
}

export function isWaitingWorkspace(waiting: readonly JumpTarget[], target: JumpTarget): boolean {
  return waiting.some((entry) => sameTarget(entry, target));
}

/** The waiting workspace after the open one, wrapping; the first one when the open one is not waiting. */
export function nextWaitingWorkspace(
  waiting: readonly JumpTarget[],
  current: JumpTarget | null,
): JumpTarget | null {
  const position = current ? waiting.findIndex((entry) => sameTarget(entry, current)) : -1;
  if (position === -1) return waiting[0] ?? null;
  if (waiting.length === 1) return null;
  return waiting[(position + 1) % waiting.length] ?? null;
}

/**
 * The waiting workspaces "Next waiting" can still take you to. The open one is among them while a
 * chat there that is not on screen asks.
 */
export function listOtherWaiting<T extends JumpTarget>(
  waiting: readonly T[],
  current: JumpTarget | null,
  asksOffScreen: boolean,
): readonly T[] {
  if (!current || asksOffScreen) return waiting;
  return waiting.filter((entry) => !sameTarget(entry, current));
}
