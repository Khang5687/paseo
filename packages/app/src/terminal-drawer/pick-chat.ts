import type { Agent } from "@/stores/session-store";
import { isWorkspaceRootAgent } from "@/subagents/workspace-root-policy";

/**
 * The chat a terminal tab can go to: the one it was popped out of on this device, else the
 * workspace's only chat. Null when that is not clear, since a wrong guess would hide the terminal.
 */
export function pickChatForTerminal(input: {
  agents: ReadonlyMap<string, Agent>;
  workspaceId: string;
  poppedFrom: string | undefined;
}): string | null {
  const { agents, workspaceId, poppedFrom } = input;
  const open = [...agents.values()].filter(
    (agent) => agent.workspaceId === workspaceId && !agent.archivedAt,
  );
  if (poppedFrom && open.some((agent) => agent.id === poppedFrom)) return poppedFrom;
  const chats = open.filter((agent) =>
    isWorkspaceRootAgent(agent, agent.parentAgentId ? agents.get(agent.parentAgentId) : undefined),
  );
  return chats.length === 1 ? chats[0].id : null;
}
