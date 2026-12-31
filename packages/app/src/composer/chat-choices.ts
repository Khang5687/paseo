import { useCallback } from "react";
import { create } from "zustand";
import type { AttachmentMetadata } from "@/attachments/types";
import { useFlagPerKey } from "@/hooks/use-flag-per-key";
import { useKeyedState } from "@/hooks/use-keyed-state";

/**
 * The chats whose draft is a queued message taken back with Edit, with the messages it stood
 * behind in the queue. Kept outside the composer, like
 * the draft itself: crossing between phone and desktop width mounts the composer again.
 */
const useQueuedMessageEdits = create<{ chats: ReadonlyMap<string, readonly string[]> }>(() => ({
  chats: new Map(),
}));

function markQueuedMessageEdit(targetKey: string, ahead: readonly string[] | null): void {
  useQueuedMessageEdits.setState((state) => {
    if (ahead === null && !state.chats.has(targetKey)) return state;
    const chats = new Map(state.chats);
    if (ahead) chats.set(targetKey, ahead);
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
  // whatever the send setting says: the user already chose to queue it. Null when the draft is
  // not such a message.
  const editedMessageAhead = useQueuedMessageEdits((state) => state.chats.get(targetKey) ?? null);
  const setEditedMessageAhead = useCallback(
    (ahead: readonly string[] | null) => markQueuedMessageEdit(targetKey, ahead),
    [targetKey],
  );
  return {
    editingPhoto,
    setEditingPhoto,
    sendOriginalImages,
    setSendOriginalImages,
    editedMessageAhead,
    setEditedMessageAhead,
  };
}
