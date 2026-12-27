import { useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import { splitReturned, type BoxContent } from "./hand-back";
import { showLeftMessages } from "./index";
import { outboxProgress, type OutboxEntry } from "./model";
import { selectReturnedEntries, selectUploadingEntry, useOutboxStore } from "./store";

/**
 * A chat's composer and its to-send list: returns the "Sending 2 of 4 photos" progress, and hands
 * back the messages he took back or whose send failed, once the composer is idle, so none is lost
 * and none is sent twice. `held` is the first one that has to wait for an empty box.
 */
export function useChatOutbox(input: {
  serverId: string;
  agentId: string;
  canRestore: boolean;
  box: BoxContent;
  /** Gets the messages oldest first, all at once. */
  restore: (entries: OutboxEntry[]) => void;
}): { sendingPhotos: { current: number; total: number } | null; held: OutboxEntry | null } {
  const { serverId, agentId, canRestore, box } = input;
  const uploading = useOutboxStore((state) => selectUploadingEntry(state, { serverId, agentId }));
  const returned = useOutboxStore(
    useShallow((state) => selectReturnedEntries(state, { serverId, agentId })),
  );
  const { ready, held } = useMemo(() => splitReturned(returned, box), [box, returned]);
  const restoreRef = useRef(input.restore);
  restoreRef.current = input.restore;
  useEffect(() => {
    if (ready.length === 0 || !canRestore) return;
    for (const entry of ready) useOutboxStore.getState().remove(entry.id);
    restoreRef.current(ready);
  }, [canRestore, ready]);

  const waiting = useOutboxStore((state) => state.waiting);
  const isLoaded = useSessionStore((state) => state.sessions[serverId]?.agents.has(agentId));
  useEffect(() => {
    if (isLoaded) showLeftMessages(serverId, agentId);
  }, [agentId, isLoaded, serverId, waiting]);
  return { sendingPhotos: uploading ? outboxProgress(uploading) : null, held };
}
