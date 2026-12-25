import { useCallback, useEffect } from "react";
import { create } from "zustand";
import { useAndroidBack } from "@/components/picture-stage";
import {
  useKeyboardShortcutsStore,
  type CommandCenterOpenOptions,
} from "@/stores/keyboard-shortcuts-store";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";

/** The list or search a chat was picked from, as it stood. */
export type PickedFrom = Pick<
  CommandCenterOpenOptions,
  "tab" | "sublist" | "query" | "archivedAgentsExpanded"
>;

const useListBehind = create<{ workspaceKey: string | null; from: PickedFrom | null }>(() => ({
  workspaceKey: null,
  from: null,
}));

/** Kept until he leaves the chat, so its Back can show that list again. */
export function rememberListBehind(
  chat: { serverId: string; workspaceId: string },
  from: PickedFrom,
): void {
  useListBehind.setState({ workspaceKey: workspaceRef(chat.serverId, chat.workspaceId).key, from });
}

function forgetListBehind(workspaceKey: string): void {
  if (useListBehind.getState().workspaceKey !== workspaceKey) return;
  useListBehind.setState({ workspaceKey: null, from: null });
}

/**
 * Back to the list he picked this chat from, on the same tab with the same words; null when he came
 * another way. It works once: the list then lies over the chat, and closing it is a plain close.
 */
export function useBackToList(
  workspace: WorkspaceRef,
  input: { isFocused: boolean; handlesAndroidBack: boolean },
): (() => void) | null {
  const { key } = workspace;
  const { isFocused, handlesAndroidBack } = input;
  const from = useListBehind((state) => (state.workspaceKey === key ? state.from : null));
  useEffect(() => (isFocused ? () => forgetListBehind(key) : undefined), [isFocused, key]);
  const back = useCallback(() => {
    if (!from) return;
    forgetListBehind(key);
    useKeyboardShortcutsStore.getState().setCommandCenterOpen(true, from);
  }, [from, key]);
  useAndroidBack(from !== null && handlesAndroidBack, back);
  return from ? back : null;
}
