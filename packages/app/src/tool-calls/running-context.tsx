import { createContext, use, type ReactNode } from "react";
import { countedBackgroundWork } from "@getpaseo/protocol/agent-state-bucket";
import { useSessionStore } from "@/stores/session-store";

const ChatWorksContext = createContext(true);

/**
 * Tells the tool calls inside whether their chat works at all: a turn runs, or it left work in the
 * background. A call keeps the status `running` for ever when its agent stops before it reports the
 * end, as when the host restarts.
 */
export function ChatWorksScope({
  serverId,
  agentId,
  isTurnActive,
  children,
}: {
  serverId: string;
  agentId: string;
  isTurnActive: boolean;
  children: ReactNode;
}) {
  const hasBackgroundWork = useSessionStore(
    (state) =>
      countedBackgroundWork(state.sessions[serverId]?.agents.get(agentId)?.backgroundWork) > 0,
  );
  return <ChatWorksContext value={isTurnActive || hasBackgroundWork}>{children}</ChatWorksContext>;
}

/**
 * Whether a call with this status still runs. Only one that says so reads the context, so the
 * finished ones do not render again when a turn starts or ends.
 */
export function useIsReallyRunning(saysRunning: boolean): boolean {
  return saysRunning && use(ChatWorksContext);
}
