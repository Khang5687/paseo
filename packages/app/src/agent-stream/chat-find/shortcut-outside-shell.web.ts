import { useEffect } from "react";
import { useActionRegistry } from "@/actions";
import { findShortcutPlatform, isFindShortcut } from "@/pane-find";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";

/**
 * Cmd+F / Ctrl+F for a chat on a screen without the app's chrome, such as the control board, where
 * no key source runs the shortcuts. The chat's own handler decides whether it can open find.
 */
export function useChatFindShortcutOutsideShell(active: boolean): void {
  const actions = useActionRegistry();
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingKeyboardEvent(event)) return;
      if (isFindShortcut(event, findShortcutPlatform()) && actions.dispatch("paseo/agent.find")) {
        event.preventDefault();
      }
    };
    // React Native TextInput stops bubbling key events, including from the composer.
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [actions, active]);
}
