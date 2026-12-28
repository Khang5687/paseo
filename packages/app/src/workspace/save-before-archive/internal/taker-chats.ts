import { isDelegatedAgent, isMainAgentLabels } from "@getpaseo/protocol/agent-labels";
import { parseInternalLink } from "@getpaseo/protocol/internal-link";
import { findPattern } from "@getpaseo/protocol/search/find-text";
import { tokenizeQuery } from "@getpaseo/protocol/search/text-match";
import { resolveAgentLabel } from "@/panels/tab-labels";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";

/**
 * Why the host refuses the chat; it shows greyed with the reason. The host's own list is
 * `takerProblem` in the server's save-before-archive/service.ts. `role` is any role label besides
 * a main agent's; a chat with none may take over.
 */
export type TakerBlock = "onHold" | "paused" | "hidden" | "subagent" | "incoming" | "role";

/** A chat that could take over, as its row shows it. */
export interface TakerChat {
  id: string;
  /** Null until the chat has a name of its own. */
  title: string | null;
  workspaceName: string | null;
  projectId: string | null;
  projectName: string | null;
  role: string | null;
  blocked: TakerBlock | null;
}

/** The chats of one project; `projectId` is null for the ones that belong to none. */
export interface TakerGroup {
  projectId: string | null;
  projectName: string | null;
  chats: TakerChat[];
}

type TakerAgent = Pick<
  Agent,
  | "id"
  | "title"
  | "workspaceId"
  | "labels"
  | "archivedAt"
  | "background"
  | "lastActivityAt"
  | "pausedAt"
  | "pausedBy"
  | "hiddenFromAgents"
>;
type TakerWorkspace = Pick<
  WorkspaceDescriptor,
  | "name"
  | "title"
  | "projectId"
  | "projectDisplayName"
  | "projectCustomName"
  | "archivingAt"
  | "archiveSave"
>;

/** One host's chats, as the box sees them. */
export interface TakerHost {
  serverId: string;
  agents: ReadonlyMap<string, TakerAgent>;
  workspaces: ReadonlyMap<string, TakerWorkspace>;
  /** The host's workspaces this press archives. */
  leavingWorkspaceIds: ReadonlySet<string>;
}

function blockOf(agent: TakerAgent): TakerBlock | null {
  const { role } = agent.labels;
  if (isDelegatedAgent(agent)) return "subagent";
  if (role === "incoming") return "incoming";
  if (role && role !== "main" && role !== "manager") return "role";
  if (agent.hiddenFromAgents) return "hidden";
  if (agent.pausedAt) return isMainAgentLabels(agent.labels) ? "onHold" : "paused";
  return null;
}

export function toTakerChat(agent: TakerAgent, workspace: TakerWorkspace | undefined): TakerChat {
  return {
    id: agent.id,
    title: resolveAgentLabel(agent.title),
    workspaceName: workspace ? (workspace.title ?? workspace.name) : null,
    projectId: workspace?.projectId ?? null,
    projectName: workspace?.projectCustomName ?? workspace?.projectDisplayName ?? null,
    role: agent.labels.role ?? null,
    blocked: blockOf(agent),
  };
}

function workspaceOf(host: TakerHost, agent: TakerAgent): TakerWorkspace | undefined {
  return agent.workspaceId ? host.workspaces.get(agent.workspaceId) : undefined;
}

/** Archived by this press, or by one that still runs. */
function isLeaving(host: TakerHost, agent: TakerAgent): boolean {
  if (agent.workspaceId && host.leavingWorkspaceIds.has(agent.workspaceId)) return true;
  const workspace = workspaceOf(host, agent);
  return Boolean(workspace?.archivingAt) || workspace?.archiveSave?.status === "saving";
}

/**
 * Every top chat of the host that stays, by project: `projectId`'s own first, then the project of
 * the newest chat. Newest first inside a project. `placedAt` keeps each chat's time from the first
 * call on, so a reply that ends while you read does not move the rows under your finger.
 */
export function listTakers(
  host: TakerHost,
  projectId: string | null,
  placedAt: Map<string, number>,
): TakerGroup[] {
  const takers: TakerAgent[] = [];
  for (const agent of host.agents.values()) {
    if (agent.archivedAt || agent.background || isDelegatedAgent(agent)) continue;
    if (isLeaving(host, agent)) continue;
    if (!placedAt.has(agent.id)) placedAt.set(agent.id, agent.lastActivityAt.getTime());
    takers.push(agent);
  }
  takers.sort((left, right) => placedAt.get(right.id)! - placedAt.get(left.id)!);
  const groups = new Map<string | null, TakerGroup>();
  for (const agent of takers) {
    const chat = toTakerChat(agent, workspaceOf(host, agent));
    const group = groups.get(chat.projectId);
    if (group) group.chats.push(chat);
    else {
      groups.set(chat.projectId, {
        projectId: chat.projectId,
        projectName: chat.projectName,
        chats: [chat],
      });
    }
  }
  const own = groups.get(projectId);
  return own
    ? [own, ...[...groups.values()].filter((group) => group !== own)]
    : [...groups.values()];
}

/**
 * The chats whose title, workspace and project hold every word of the query. Words typed without
 * marks also find words with them, as Find in a chat does.
 */
export function searchTakers(groups: readonly TakerGroup[], query: string): TakerGroup[] {
  const words = tokenizeQuery(query).flatMap(
    (word) => findPattern(word, { anyAccent: true }) ?? [],
  );
  return groups.flatMap((group) => {
    const chats = group.chats.filter((chat) => {
      const text = [chat.title, chat.workspaceName, chat.projectName].join("\n").normalize("NFC");
      return words.every((word) => text.search(word) >= 0);
    });
    return chats.length > 0 ? [{ ...group, chats }] : [];
  });
}

export interface ChatRef {
  /** The host a link names; null for a bare id. */
  serverId: string | null;
  /** The id, or its first 8 characters or more. */
  id: string;
}

/** Reads a pasted chat id or `paseo://` link; null when the text is neither. */
export function parseChatRef(text: string): ChatRef | null {
  const trimmed = text.trim();
  if (/^[0-9a-f]{8}[0-9a-f-]{0,28}$/i.test(trimmed)) {
    return { serverId: null, id: trimmed.toLowerCase() };
  }
  const link = parseInternalLink(trimmed);
  return link?.kind === "agent" ? { serverId: link.serverId, id: link.agentId } : null;
}

export type ChatRefProblem = "notFound" | "ambiguous" | "archived" | "otherHost" | "leaving";

export type ChatRefResult =
  | { kind: "chat"; chat: TakerChat }
  | { kind: "problem"; problem: ChatRefProblem }
  /** This device does not know it. The host may: it keeps archived and background chats. */
  | { kind: "askHost" };

/** Finds the chat a pasted id or link names, from what this device knows. */
export function findChatByRef(
  ref: ChatRef,
  host: TakerHost,
  otherHosts: readonly Pick<TakerHost, "agents">[],
): ChatRefResult {
  if (ref.serverId !== null && ref.serverId !== host.serverId) {
    return { kind: "problem", problem: "otherHost" };
  }
  const known = agentsById(host.agents, ref.id);
  const live = known.filter((agent) => !agent.archivedAt);
  if (live.length > 1) return { kind: "problem", problem: "ambiguous" };
  if (live.length === 1) return describeFound(live[0]!, workspaceOf(host, live[0]!), host);
  if (known.length > 0) return { kind: "problem", problem: "archived" };
  if (otherHosts.some(({ agents }) => agentsById(agents, ref.id).length > 0)) {
    return { kind: "problem", problem: "otherHost" };
  }
  return { kind: "askHost" };
}

/** What the host's own answer for the id means for the box. */
export function describeFound(
  agent: TakerAgent,
  workspace: TakerWorkspace | undefined,
  host: TakerHost,
): ChatRefResult {
  if (agent.archivedAt) return { kind: "problem", problem: "archived" };
  if (isLeaving(host, agent)) return { kind: "problem", problem: "leaving" };
  return { kind: "chat", chat: toTakerChat(agent, workspace) };
}

function agentsById(agents: ReadonlyMap<string, TakerAgent>, id: string): TakerAgent[] {
  const exact = agents.get(id);
  if (exact) return [exact];
  return [...agents.values()].filter((agent) => agent.id.startsWith(id));
}
