/**
 * A chat opened for what just came in it: a notification, or a card on Needs you. It waits here
 * until the chat takes it, so the chat opens at its end and not where it was being read.
 */
interface LatestRequest {
  serverId: string;
  workspaceId?: string | null;
  /** Null when only the workspace is known; the agent it shows takes the request. */
  agentId: string | null;
}

let pending: LatestRequest | null = null;
const listeners = new Set<() => void>();

export function requestLatest(request: LatestRequest): void {
  pending = request;
  for (const listener of listeners) listener();
}

/** Whether this chat was opened for what came in it. The request is taken once. */
export function takeLatest(
  serverId: string,
  workspaceId: string | null | undefined,
  agentId: string,
): boolean {
  if (pending?.serverId !== serverId) return false;
  const isForChat = pending.agentId
    ? pending.agentId === agentId
    : Boolean(workspaceId) && pending.workspaceId === workspaceId;
  if (isForChat) pending = null;
  return isForChat;
}

export function subscribeLatest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
