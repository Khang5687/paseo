import { useCallback, useEffect, useSyncExternalStore } from "react";

interface ChatRef {
  serverId: string;
  agentId: string;
}

let typingIn: string | null = null;
const listeners = new Set<() => void>();
const chatKey = ({ serverId, agentId }: ChatRef) => `${serverId}:${agentId}`;

function setTypingIn(next: string | null): void {
  if (next === typingIn) return;
  typingIn = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For the find bar: takes the focus of its field, and gives it up when the bar goes. */
export function useReportChatFindTyping(chat: ChatRef): (isTyping: boolean) => void {
  const key = chatKey(chat);
  const report = useCallback(
    (isTyping: boolean) => {
      if (isTyping) setTypingIn(key);
      else if (typingIn === key) setTypingIn(null);
    },
    [key],
  );
  // A field that is removed with the focus in it does not blur.
  useEffect(() => () => report(false), [report]);
  return report;
}

/** Whether the cursor is in this chat's find field. */
export function useIsTypingInChatFind(chat: ChatRef): boolean {
  const key = chatKey(chat);
  return useSyncExternalStore(
    subscribe,
    () => typingIn === key,
    () => false,
  );
}
