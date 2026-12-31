import type { ArchivedWorkspace, ArchivedWorkspaceLookup } from "@/archived-workspaces";
import type { GatedWorkspaceRouteState } from "@/screens/workspace/workspace-route-state";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

/** An archived chat to read where its workspace would be. */
export interface ArchivedChat {
  agentId: string;
  /** Null when the host cannot list what it has archived. */
  workspace: ArchivedWorkspace | null;
}

/** The route states a chat can be read in: archived, or archived for good. */
export type ArchivedCoverState = Extract<
  GatedWorkspaceRouteState,
  { kind: "archived" | "recoveryUnavailable" }
>;

export type ArchivedChatChoice =
  | { kind: "chat"; state: ArchivedCoverState; chat: ArchivedChat }
  /** The host has not said yet which chats the archived workspace holds. */
  | { kind: "looking" }
  | { kind: "none" };

const NONE: ArchivedChatChoice = { kind: "none" };

/**
 * Which chat a covered workspace shows: the one the link, search row or list named, else the one
 * used last. A workspace that cannot come back still shows its chats while the host holds it
 * archived; without that it is a workspace the host does not know.
 */
export function chooseArchivedChat(input: {
  cover: GatedWorkspaceRouteState | null;
  pendingOpenTarget: WorkspaceTabTarget | null;
  archive: ArchivedWorkspaceLookup;
}): ArchivedChatChoice {
  const { cover, pendingOpenTarget, archive } = input;
  if (cover?.kind !== "archived" && cover?.kind !== "recoveryUnavailable") return NONE;
  if (cover.kind === "recoveryUnavailable" && archive.workspace === null) return NONE;
  const agentId =
    pendingOpenTarget?.kind === "agent"
      ? pendingOpenTarget.agentId
      : archive.workspace?.agents[0]?.id;
  if (agentId) {
    return { kind: "chat", state: cover, chat: { agentId, workspace: archive.workspace } };
  }
  // A lookup that failed is asked again and again; the page without a chat can wait for no answer.
  return archive.pending && !archive.failed ? { kind: "looking" } : NONE;
}

export function isSameArchivedChat(left: ArchivedChatChoice, right: ArchivedChatChoice): boolean {
  if (left.kind !== "chat" || right.kind !== "chat") return left.kind === right.kind;
  return left.chat.agentId === right.chat.agentId && left.chat.workspace === right.chat.workspace;
}

/**
 * The choice to show after `last`. Partway through an unarchive the host stops listing the chat as
 * archived and the live workspace takes its tab, while the cover is still up: it keeps its chat.
 */
export function keepArchivedChat(
  last: ArchivedChatChoice,
  next: ArchivedChatChoice,
  cover: GatedWorkspaceRouteState | null,
): ArchivedChatChoice {
  if (last.kind !== "chat") return next;
  if (cover?.kind !== "archived" || cover.recovery.phase !== "unarchiving") return next;
  return { kind: "chat", state: cover, chat: last.chat };
}
