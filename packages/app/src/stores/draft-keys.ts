import { generateMessageId } from "@/types/stream";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

export const NEW_WORKSPACE_DRAFT_KEY = "new-workspace";
// Not under `new-workspace:`, whose other keys are legacy chat drafts.
const NEW_WORKSPACE_TERMINAL_DRAFT_KEY = "new-workspace-terminal";
const WORKSPACE_TAB_DRAFT_PREFIX = "draft:";
const NEW_WORKSPACE_FORK_DRAFT_PREFIX = `${NEW_WORKSPACE_DRAFT_KEY}:draft:`;
const NEW_WORKSPACE_PROJECT_DRAFT_PREFIX = `${NEW_WORKSPACE_DRAFT_KEY}:project:`;

export function generateDraftId(): string {
  return `draft_${generateMessageId()}`;
}

// Each project keeps its own unsent prompt. The draft belongs to the project the
// form shows: the one the screen was opened for (the sidebar "+", the project's
// "New workspace" row, the shortcut from an active workspace), or the one picked
// in it since, which takes the words along (`screens/new-workspace/picked-project`).
export function buildNewWorkspaceDraftKey(input: {
  draftId?: string;
  serverId?: string;
  sourceDirectory?: string;
  projectId?: string;
}): string {
  const explicitDraftId = input.draftId?.trim();
  if (explicitDraftId) {
    return `${NEW_WORKSPACE_FORK_DRAFT_PREFIX}${explicitDraftId}`;
  }
  const serverId = input.serverId?.trim();
  const projectRef = input.sourceDirectory?.trim() || input.projectId?.trim();
  if (serverId && projectRef) {
    return `${NEW_WORKSPACE_PROJECT_DRAFT_PREFIX}${serverId}\u0000${projectRef}`;
  }
  return NEW_WORKSPACE_DRAFT_KEY;
}

/** The terminal prompt beside the chat prompt that `buildNewWorkspaceDraftKey` names. */
export function buildNewWorkspaceTerminalDraftKey(draftId?: string): string {
  const explicitDraftId = draftId?.trim();
  return explicitDraftId
    ? `${NEW_WORKSPACE_TERMINAL_DRAFT_KEY}:${explicitDraftId}`
    : NEW_WORKSPACE_TERMINAL_DRAFT_KEY;
}

export function isLegacyNewWorkspaceDraftKey(draftKey: string): boolean {
  return (
    draftKey.startsWith(`${NEW_WORKSPACE_DRAFT_KEY}:`) &&
    !draftKey.startsWith(NEW_WORKSPACE_FORK_DRAFT_PREFIX) &&
    !draftKey.startsWith(NEW_WORKSPACE_PROJECT_DRAFT_PREFIX)
  );
}

export function isWorkspaceTabDraftKey(draftKey: string): boolean {
  return draftKey.startsWith(WORKSPACE_TAB_DRAFT_PREFIX);
}

export function buildDraftStoreKey(input: {
  serverId: string;
  agentId: string;
  draftId?: string | null;
}): string {
  const serverId = input.serverId.trim();
  const explicitDraftId = input.draftId?.trim();
  if (explicitDraftId) {
    return `${WORKSPACE_TAB_DRAFT_PREFIX}${serverId}:${explicitDraftId}`;
  }
  return `agent:${serverId}:${input.agentId.trim()}`;
}

/** The chat whose message box a draft key names, or null for any other draft. */
export function parseChatDraftKey(draftKey: string): { serverId: string; agentId: string } | null {
  const [, serverId, agentId] = /^agent:(.+):([^:]+)$/.exec(draftKey) ?? [];
  return serverId && agentId ? { serverId, agentId } : null;
}

/** The composer draft a workspace tab owns, or null for tabs without a composer. */
export function buildTabDraftStoreKey(input: {
  serverId: string;
  tabId: string;
  target: WorkspaceTabTarget;
}): string | null {
  if (input.target.kind === "agent") {
    return buildDraftStoreKey({ serverId: input.serverId, agentId: input.target.agentId });
  }
  if (input.target.kind === "draft") {
    return buildDraftStoreKey({
      serverId: input.serverId,
      agentId: input.tabId,
      draftId: input.target.draftId,
    });
  }
  return null;
}
