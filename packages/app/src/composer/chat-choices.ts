import { useCallback } from "react";
import { create } from "zustand";
import type { AttachmentMetadata } from "@/attachments/types";
import { useFlagPerKey } from "@/hooks/use-flag-per-key";
import { useKeyedState } from "@/hooks/use-keyed-state";

/**
 * The chats whose draft is a queued message taken back with Edit. Kept outside the composer, like
 * the draft itself: crossing between phone and desktop width mounts the composer again.
 */
const useQueuedMessageEdits = create<{ chats: ReadonlySet<string> }>(() => ({
  chats: new Set(),
}));

function markQueuedMessageEdit(targetKey: string, editing: boolean): void {
  useQueuedMessageEdits.setState((state) => {
    if (state.chats.has(targetKey) === editing) return state;
    const chats = new Set(state.chats);
    if (editing) chats.add(targetKey);
    else chats.delete(targetKey);
    return { chats };
  });
}

/**
 * What the owner set up in the composer for one chat's next message. One composer shows many chats
 * in turn, so each choice stays with the chat it was made in.
 */
export function useChatChoices(targetKey: string) {
  // Closing the editor on a switch also keeps its result out of the next chat's draft.
  const [editingPhoto, setEditingPhoto] = useKeyedState<AttachmentMetadata | null>(targetKey, null);
  // "Send original size" from the attach menu: applies to the next message that carries pictures,
  // then turns itself off. Off by default and never remembered across restarts.
  const [sendOriginalImages, setSendOriginalImages] = useFlagPerKey(targetKey);
  // A queued message taken back with Edit goes back to the queue on Enter while the turn runs,
  // whatever the send setting says: the user already chose to queue it.
  const isEditingQueuedMessage = useQueuedMessageEdits((state) => state.chats.has(targetKey));
  const setIsEditingQueuedMessage = useCallback(
    (editing: boolean) => markQueuedMessageEdit(targetKey, editing),
    [targetKey],
  );
  return {
    editingPhoto,
    setEditingPhoto,
    sendOriginalImages,
    setSendOriginalImages,
    isEditingQueuedMessage,
    setIsEditingQueuedMessage,
  };
}
