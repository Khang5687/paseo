import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { KeyboardEvents } from "react-native-keyboard-controller";
import { isNative } from "@/constants/platform";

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

/**
 * For the find bar: takes the focus of its field, and gives it up when the bar goes. Android's Back
 * closes the keyboard and leaves the field focused; he is reading then, not typing.
 */
export function useReportChatFindTyping(chat: ChatRef): (isFocused: boolean) => void {
  const key = chatKey(chat);
  const isFocused = useRef(false);
  const report = useCallback(
    (isTyping: boolean) => {
      if (isTyping) setTypingIn(key);
      else if (typingIn === key) setTypingIn(null);
    },
    [key],
  );
  useEffect(() => {
    if (!isNative) return;
    const subscriptions = [
      KeyboardEvents.addListener("keyboardDidShow", () => report(isFocused.current)),
      KeyboardEvents.addListener("keyboardDidHide", () => report(false)),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, [report]);
  // A field that is removed with the focus in it does not blur.
  useEffect(() => () => report(false), [report]);
  return useCallback(
    (focused: boolean) => {
      isFocused.current = focused;
      report(focused);
    },
    [report],
  );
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
