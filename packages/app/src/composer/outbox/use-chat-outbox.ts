import { useEffect, useRef } from "react";
import { outboxProgress, type OutboxEntry } from "./model";
import { selectChatOutboxEntry, useOutboxStore } from "./store";

/**
 * A chat's composer and its to-send list: returns the "Sending 2 of 4 photos" progress, or null,
 * and hands back a message whose send resumed after a restart and failed for real, once the
 * composer is idle and empty, so it is never lost and never sent twice.
 */
export function useChatOutbox(input: {
  serverId: string;
  agentId: string;
  canRestore: boolean;
  restore: (entry: OutboxEntry) => void;
}): { current: number; total: number } | null {
  const { serverId, agentId, canRestore } = input;
  const sending = useOutboxStore((state) =>
    selectChatOutboxEntry(state, { serverId, agentId, failed: false }),
  );
  const failed = useOutboxStore((state) =>
    selectChatOutboxEntry(state, { serverId, agentId, failed: true }),
  );
  const restoreRef = useRef(input.restore);
  restoreRef.current = input.restore;
  useEffect(() => {
    if (!failed || !canRestore) return;
    useOutboxStore.getState().remove(failed.id);
    restoreRef.current(failed);
  }, [canRestore, failed]);
  return sending ? outboxProgress(sending) : null;
}
