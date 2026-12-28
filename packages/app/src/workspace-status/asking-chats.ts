import {
  deriveAgentStateBucket,
  isAgentWaitingOnlyOnCommands,
  type AgentStateBucketInput,
} from "@getpaseo/protocol/agent-state-bucket";
import { resolveAgentLabel } from "@/panels/tab-labels";
import type { Agent, SessionState, WorkspaceDescriptor } from "@/stores/session-store";
import {
  hostNamesAsker,
  isWorkspaceActivityRoot,
  openAskTimes,
  stateEnteredAt,
  toAgentStateBucketInput,
} from "@/utils/workspace-agent-activity";

type AskingSession = Pick<SessionState, "agents" | "serverInfo" | "threadAgents" | "workspaces">;

/** The chat behind a row's asking mark, when the row alone does not say which one it is. */
export interface AskingChat {
  agentId: string;
  /** Null while the chat has no name of its own, or is not loaded here. */
  title: string | null;
  /** How many other chats there ask you too. */
  more: number;
}

/**
 * One chat's state as its workspace's row counts it. A chat the row leaves out (a subagent, which
 * asks its parent) keeps its own state, a permission box too, but its questions and commands do not
 * mark its tab: the row would not have that mark.
 */
export function selectAgentBucketInput(
  session: Pick<AskingSession, "agents" | "serverInfo" | "workspaces">,
  agent: Agent,
): AgentStateBucketInput {
  const input = toAgentStateBucketInput(
    agent,
    session.serverInfo?.features?.ownerTodoCommands === true,
  );
  const workspace = agent.workspaceId ? session.workspaces.get(agent.workspaceId) : undefined;
  if (isWorkspaceActivityRoot(agent, session.agents) || hostNamesAsker(workspace, agent.id)) {
    return input;
  }
  return { ...input, awaitingAnswer: false, openQuestionCount: 0, waitingCommandCount: 0 };
}

/**
 * The chat a row names: the one that waits longest among those that give the row its mark. Null
 * when there is nothing to tell apart: the workspace holds one chat, or a chat on screen asks.
 */
export function findAskingChat(input: {
  session: AskingSession;
  workspaceId: string;
  /** The row's mark is the command one: every chat there that asks only wants commands run. */
  commandsOnly: boolean;
  /** The chats on screen; empty while the workspace is not the open one. */
  shownAgentIds: readonly string[];
}): AskingChat | null {
  const { session, commandsOnly, shownAgentIds } = input;
  const workspace = session.workspaces.get(input.workspaceId);
  if (!workspace) return null;

  const chatIds = listChatIds(session, workspace);
  if (chatIds.length < 2) return null;

  // Beside a question, a chat that only wants a command run is not what coloured the row.
  const asking = listAsks(session, workspace, chatIds).filter(
    (ask) => commandsOnly || !ask.commandsOnly,
  );
  const [first] = asking;
  if (!first || asking.some((ask) => shownAgentIds.includes(ask.agentId))) return null;
  return {
    agentId: first.agentId,
    title: resolveAgentLabel(session.agents.get(first.agentId)?.title),
    more: asking.length - 1,
  };
}

/**
 * The chats that ask, whether or not the row needs to name one. The first is the one its mark stands
 * for: the longest waiting question, or the longest waiting command when nothing else asks.
 */
export function listAskers(session: AskingSession, workspaceId: string): string[] {
  const workspace = session.workspaces.get(workspaceId);
  if (!workspace) return [];
  return listAsks(session, workspace, listChatIds(session, workspace))
    .sort((left, right) => Number(left.commandsOnly) - Number(right.commandsOnly))
    .map((ask) => ask.agentId);
}

interface Ask {
  agentId: string;
  commandsOnly: boolean;
  since: number;
}

/** What those chats ask, the longest waiting first. */
function listAsks(
  session: AskingSession,
  workspace: WorkspaceDescriptor,
  chatIds: readonly string[],
): Ask[] {
  return chatIds
    .flatMap((agentId) => askOf(session, workspace, agentId) ?? [])
    .sort((left, right) => left.since - right.since);
}

/** The chats that can colour the row: its own, and any the host names that it counts besides. */
function listChatIds(session: AskingSession, workspace: WorkspaceDescriptor): string[] {
  const own = (session.threadAgents.get(workspace.id)?.agentIds ?? []).filter((agentId) => {
    const agent = session.agents.get(agentId);
    return agent !== undefined && isWorkspaceActivityRoot(agent, session.agents);
  });
  const named = (workspace.askedBy?.agentIds ?? []).filter((agentId) =>
    hostNamesAsker(workspace, agentId),
  );
  return [...new Set([...own, ...named])];
}

function askOf(
  session: AskingSession,
  workspace: WorkspaceDescriptor,
  agentId: string,
): Ask | null {
  const agent = session.agents.get(agentId);
  // Only the host's word puts a chat that is not loaded here in the list.
  if (!agent) return { agentId, commandsOnly: workspace.commandsOnly === true, since: Infinity };
  const bucketInput = selectAgentBucketInput(session, agent);
  if (deriveAgentStateBucket(bucketInput) !== "needs_input") return null;
  return {
    agentId,
    commandsOnly: isAgentWaitingOnlyOnCommands(bucketInput),
    since: askedSince(agent),
  };
}

function askedSince(agent: Agent): number {
  // A permission box has no time of its own, and the agent's moves with every event, which would
  // change the order between two presses. It comes first: it stops the agent.
  if (agent.pendingPermissions.length > 0) return -Infinity;
  const [firstAsked] = openAskTimes(agent);
  return (firstAsked ? new Date(firstAsked) : stateEnteredAt(agent, "needs_input")).getTime();
}
