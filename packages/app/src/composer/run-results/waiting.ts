import type { AgentTodoRunResult } from "@getpaseo/protocol/messages";
import { todoRunMessage, type TodoRunMessage } from "@getpaseo/protocol/owner-todo-commands";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useSessionStore, type SessionStateWithoutStream } from "@/stores/session-store";

const NO_RESULTS: readonly AgentTodoRunResult[] = [];

function waitingOn(
  session: SessionStateWithoutStream | undefined,
  agentId: string,
): readonly AgentTodoRunResult[] {
  if (!hostSupportsFeature(session?.serverInfo, "runResultChips")) return NO_RESULTS;
  return session?.agents?.get(agentId)?.runResults ?? NO_RESULTS;
}

/** The finished runs that wait on a chat for the owner's next message, the same on every device. */
export function useWaitingRunResults(
  serverId: string,
  agentId: string,
): readonly AgentTodoRunResult[] {
  return useSessionStore((state) => waitingOn(state.sessions[serverId], agentId));
}

/** The same runs, as the message that carries them will write them. */
export function waitingRunMessages(serverId: string, agentId: string): TodoRunMessage[] {
  return waitingOn(useSessionStore.getState().sessions[serverId], agentId).map(todoRunMessage);
}
