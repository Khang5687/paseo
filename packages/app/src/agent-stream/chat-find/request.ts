import { usePanelStore } from "@/stores/panel-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";

interface ChatRef {
  serverId: string;
  agentId: string;
}

let pending: ChatRef | null = null;
const listeners = new Set<() => void>();

/** Opens the chat with its find bar open. The chat takes the request once, when it is showing. */
export function openChatFind(chat: ChatRef): void {
  pending = { serverId: chat.serverId, agentId: chat.agentId };
  for (const listener of listeners) listener();
  navigateToAgent(chat);
  // From the phone's sidebar the chat sits under it.
  usePanelStore.getState().showMobileAgent();
}

export function takeChatFindRequest(chat: ChatRef): boolean {
  if (pending?.serverId !== chat.serverId || pending.agentId !== chat.agentId) return false;
  pending = null;
  return true;
}

export function subscribeChatFindRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
