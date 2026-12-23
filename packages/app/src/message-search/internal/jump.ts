/**
 * A jump a search result asked for, waiting for its chat to mount. The chat takes it once, so a
 * later visit to the same chat opens where the user left it.
 */
export interface MessageJump {
  serverId: string;
  agentId: string;
  /** The wire epoch the match was found in. */
  epoch: string;
  /** The matched message's last seq. */
  seq: number;
  role: "user" | "assistant";
  /** The words to mark, as the message spells them. */
  needle: string;
  /** Open chat find on the query instead of only marking the match, to step through every match. */
  find: string | null;
}

let pending: MessageJump | null = null;
const listeners = new Set<() => void>();

export function requestMessageJump(jump: MessageJump): void {
  pending = jump;
  for (const listener of listeners) listener();
}

/** The jump for this chat, removed from the queue. Null when none waits. */
export function takeMessageJump(serverId: string, agentId: string): MessageJump | null {
  if (pending?.serverId !== serverId || pending.agentId !== agentId) return null;
  const jump = pending;
  pending = null;
  return jump;
}

/** Whether a jump into this chat waits to be taken. */
export function hasMessageJump(serverId: string, agentId: string): boolean {
  return pending?.serverId === serverId && pending.agentId === agentId;
}

export function subscribeMessageJumps(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
