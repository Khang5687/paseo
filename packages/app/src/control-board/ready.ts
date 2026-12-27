import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import { prepareMarkdownSource } from "@/components/markdown/source";
import type { NeedsYouSessionInput } from "@/needs-you/model";
import type { Agent } from "@/stores/session-store";
import { isWorkspaceRootAgent } from "@/subagents/workspace-root-policy";
import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";

// The READY list (docs/control-board.md): chats that finished with nothing read yet, and chats
// that failed. It reads the same status the sidebar dots read, so a chat read on any device (its
// unread mark cleared on the host) leaves the list by itself. Looking at a row clears nothing;
// only Mark read does.

export interface ReadyChat {
  /** `serverId:workspaceId`. */
  key: string;
  serverId: string;
  workspaceId: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  kind: "finished" | "failed";
  /** When it finished or failed, in ms; null when the host did not say. */
  since: number | null;
  /** The agents whose unread mark Mark read clears. */
  unreadAgentIds: string[];
  /** The agent a reply goes to: the chat's own agent, not a subagent inside it. */
  replyAgentId: string | null;
  /** Why it failed, as the agent reported it; null for a finished chat. */
  error: string | null;
}

function workspaceAgents(session: NeedsYouSessionInput, workspaceId: string): Agent[] {
  const ids = session.threadAgents.get(workspaceId)?.agentIds ?? [];
  return ids.flatMap((id) => {
    const agent = session.agents.get(id);
    return agent ? [agent] : [];
  });
}

function isUnread(agent: Agent): boolean {
  return Boolean(agent.requiresAttention) && agent.attentionReason !== "permission";
}

function findRootAgent(session: NeedsYouSessionInput, agents: readonly Agent[]): Agent | undefined {
  return agents.find((agent) =>
    isWorkspaceRootAgent(
      agent,
      agent.parentAgentId ? session.agents.get(agent.parentAgentId) : undefined,
    ),
  );
}

/** The chat's own agent, not a subagent inside it; null while none is loaded. */
export function findChatAgentId(
  session: NeedsYouSessionInput | undefined,
  workspaceId: string,
): string | null {
  if (!session) return null;
  return findRootAgent(session, workspaceAgents(session, workspaceId))?.id ?? null;
}

function readyChat(
  serverId: string,
  session: NeedsYouSessionInput,
  workspaceId: string,
): ReadyChat | null {
  const workspace = session.workspaces.get(workspaceId);
  if (!workspace || workspace.background || workspace.archivingAt) return null;
  const effective = deriveEffectiveWorkspaceStatus({
    serverId,
    workspace,
    workspaceAgentActivity: session.workspaceAgentActivity,
  });
  if (effective.status !== "attention" && effective.status !== "failed") return null;
  const agents = workspaceAgents(session, workspaceId);
  const unread = agents.filter(isUnread);
  const root = findRootAgent(session, agents);
  const kind = effective.status === "failed" ? "failed" : "finished";
  return {
    key: `${serverId}:${workspaceId}`,
    serverId,
    workspaceId,
    projectId: workspace.projectId ?? null,
    projectName: workspace.projectCustomName ?? workspace.projectDisplayName ?? null,
    title: workspace.title ?? workspace.name,
    kind,
    since: effective.enteredAt?.getTime() ?? null,
    unreadAgentIds: unread.map((agent) => agent.id),
    replyAgentId: root?.id ?? unread[0]?.id ?? null,
    error: kind === "failed" ? failureReason(unread, root) : null,
  };
}

/** Why a chat failed: the error of the agent that failed, else of the chat's own agent. */
function failureReason(unread: readonly Agent[], root: Agent | undefined): string | null {
  const failedAgent = unread.find((agent) => agent.attentionReason === "error") ?? root;
  return failedAgent?.lastError ?? null;
}

interface TimelineEntryInput {
  item: { type: string; text?: string };
}

/** The newest assistant message's words in a page of timeline entries (oldest first). */
export function lastReplyText(entries: readonly TimelineEntryInput[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const item = entries[index]?.item;
    if (item?.type === "assistant_message" && item.text?.trim()) return item.text.trim();
  }
  return null;
}

const MARKDOWN_IMAGE = /!\[([^\]]*)\]\((?:<([^>]*)>|((?:[^\s()]|\([^\s()]*\))*))[^)]*\)/g;

/** The line of dashes under a table's head. */
const TABLE_RULE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*\n?/gm;
const TABLE_ROW = /^[ \t]*\|(.+)\|[ \t]*$/gm;

/** A reply as the READY rows show it, in plain words: no marks, and a picture reads as its name. */
export function plainReplyText(reply: string): string {
  const named = reply.replace(
    MARKDOWN_IMAGE,
    (whole, name: string, quotedSource?: string, source?: string) =>
      name.trim() || (quotedSource ?? source)?.split(/[\\/]/).pop() || whole,
  );
  return stripMarkdownToText(named)
    .replace(TABLE_RULE, "")
    .replace(TABLE_ROW, (_row, cells: string) =>
      cells
        .split("|")
        .map((cell) => cell.trim())
        .join(" · "),
    );
}

/** True when a reply shows a picture, so the READY row lights Mark up (the mark-up pad). */
export function replyHasPicture(reply: string): boolean {
  return prepareMarkdownSource(reply).images.length > 0;
}

/** Every READY chat on every host: the failed ones first, then the one waiting longest. */
export function listReadyChats(
  sessions: Readonly<Record<string, NeedsYouSessionInput>>,
): ReadyChat[] {
  const chats: ReadyChat[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const workspaceId of session.workspaces.keys()) {
      const chat = readyChat(serverId, session, workspaceId);
      if (chat) chats.push(chat);
    }
  }
  const rank = (chat: ReadyChat) => (chat.kind === "failed" ? 0 : 1);
  return chats.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.since ?? Number.MAX_SAFE_INTEGER) - (b.since ?? Number.MAX_SAFE_INTEGER) ||
      a.key.localeCompare(b.key),
  );
}

/**
 * What a row does, apart from drawing it. Opening a row or its whole reply only remembers that it
 * is open; Mark read clears the unread mark of every agent in the chat, on the host, so the chat
 * leaves READY on every device.
 */
export function createReadyActions(input: {
  clearAttention: (serverId: string, agentIds: string[]) => void;
  setExpanded: (key: string, on: boolean) => void;
}) {
  return {
    expand: (chat: ReadyChat, on: boolean) => input.setExpanded(chat.key, on),
    markRead: (chat: ReadyChat) => {
      // An agent this device has not loaded yet: its chat's own agent carries the mark.
      const fallback = chat.replyAgentId ? [chat.replyAgentId] : [];
      const agentIds = chat.unreadAgentIds.length > 0 ? chat.unreadAgentIds : fallback;
      if (agentIds.length > 0) input.clearAttention(chat.serverId, agentIds);
    },
  };
}
