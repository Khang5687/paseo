import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { KeyboardEvents } from "react-native-keyboard-controller";
import { isNative } from "@/constants/platform";

interface ChatField {
  serverId: string;
  agentId: string;
  /** Which of the chat's two fields: that of the find bar, or the message box. */
  field: "find" | "messageBox";
}

let typingIn: string | null = null;
const listeners = new Set<() => void>();
const fieldKey = ({ serverId, agentId, field }: ChatField) => `${field}:${serverId}:${agentId}`;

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
 * For the field itself: takes its focus, and gives it up when the field goes. Android's Back closes
 * the keyboard and leaves the field focused; he is reading then, not typing.
 */
export function useReportTyping(chatField: ChatField): (isFocused: boolean) => void {
  const key = fieldKey(chatField);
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

/** Whether he types in this field of the chat. */
export function useIsTyping(chatField: ChatField): boolean {
  const key = fieldKey(chatField);
  return useSyncExternalStore(
    subscribe,
    () => typingIn === key,
    () => false,
  );
}
