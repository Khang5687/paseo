import type { AgentAddress } from "@getpaseo/protocol/addresses";
import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import { useMemo } from "react";
import { useShallow } from "zustand/shallow";
import { resolveAgentLabel } from "@/agent-presentation";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  useSessionStore,
  type Agent,
  type SessionStateWithoutStream,
} from "@/stores/session-store";

function findAgent(
  sessions: Record<string, SessionStateWithoutStream>,
  chat: AgentAddress,
): Agent | null {
  const session = sessions[chat.serverId];
  return session?.agents.get(chat.agentId) ?? session?.agentDetails.get(chat.agentId) ?? null;
}

export interface SubagentRecipient {
  /** The subagent's title, or null while it has none. */
  name: string | null;
  /** The agent that started it, while a message can go there: not archived, its host connected. */
  parent: (AgentAddress & { name: string | null; workspaceId: string | null; cwd: string }) | null;
}

const NOT_A_SUBAGENT = {
  isSubagent: false,
  name: null,
  parentServerId: null,
  parentAgentId: null,
  parentName: null,
  isParentLive: false,
  parentWorkspaceId: null,
  parentCwd: "",
};

/** Who a subagent's message box writes to, or null for a chat nobody else started. */
export function useSubagentRecipient(
  serverId: string,
  agentId: string,
  enabled: boolean,
): SubagentRecipient | null {
  const read = useSessionStore(
    useShallow((state) => {
      const agent = enabled ? findAgent(state.sessions, { serverId, agentId }) : null;
      const address = agent && getParentAddressFromLabels(agent.labels, serverId);
      if (!agent || !address) return NOT_A_SUBAGENT;
      const parent = findAgent(state.sessions, address);
      return {
        isSubagent: true,
        name: resolveAgentLabel(agent.title),
        parentServerId: address.serverId,
        parentAgentId: address.agentId,
        parentName: resolveAgentLabel(parent?.title),
        isParentLive: parent !== null && !parent.archivedAt,
        parentWorkspaceId: parent?.workspaceId ?? null,
        parentCwd: parent?.cwd ?? "",
      };
    }),
  );
  const isConnected = useHostRuntimeIsConnected(read.parentServerId ?? serverId);
  const canReachParent = read.isParentLive && isConnected;
  return useMemo(() => {
    if (!read.isSubagent) return null;
    return {
      name: read.name,
      parent:
        canReachParent && read.parentServerId && read.parentAgentId
          ? {
              serverId: read.parentServerId,
              agentId: read.parentAgentId,
              name: read.parentName,
              workspaceId: read.parentWorkspaceId,
              cwd: read.parentCwd,
            }
          : null,
    };
  }, [canReachParent, read]);
}
