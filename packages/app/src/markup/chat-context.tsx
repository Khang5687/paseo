import { createContext, useContext, useMemo, type ReactNode } from "react";

/**
 * The chat a message's pictures belong to. Set around a chat's timeline; pictures elsewhere
 * (changelog, plugin pages) have none and get no Mark up.
 */
export interface MarkUpChat {
  serverId: string;
  agentId: string;
}

const MarkUpChatContext = createContext<MarkUpChat | null>(null);

export function MarkUpChatProvider({
  serverId,
  agentId,
  children,
}: MarkUpChat & { children: ReactNode }) {
  const value = useMemo(() => ({ serverId, agentId }), [agentId, serverId]);
  return <MarkUpChatContext.Provider value={value}>{children}</MarkUpChatContext.Provider>;
}

export function useMarkUpChat(): MarkUpChat | null {
  return useContext(MarkUpChatContext);
}
