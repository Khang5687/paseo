import { useEffect, useRef } from "react";
import { useSessionStore } from "@/stores/session-store";
import { showLeftMessages } from "./index";
import { outboxProgress, type OutboxEntry } from "./model";
import { selectReturnedEntry, selectUploadingEntry, useOutboxStore } from "./store";

/**
 * A chat's composer and its to-send list: returns the "Sending 2 of 4 photos" progress, or null,
 * and hands back a message he took back or whose send failed after the composer let go of it, once
 * the composer is idle, so it is never lost and never sent twice.
 */
export function useChatOutbox(input: {
  serverId: string;
  agentId: string;
  canRestore: boolean;
  restore: (entry: OutboxEntry) => void;
}): { current: number; total: number } | null {
  const { serverId, agentId, canRestore } = input;
  const uploading = useOutboxStore((state) => selectUploadingEntry(state, { serverId, agentId }));
  const returned = useOutboxStore((state) => selectReturnedEntry(state, { serverId, agentId }));
  const restoreRef = useRef(input.restore);
  restoreRef.current = input.restore;
  useEffect(() => {
    if (!returned || !canRestore) return;
    useOutboxStore.getState().remove(returned.id);
    restoreRef.current(returned);
  }, [canRestore, returned]);

  const waiting = useOutboxStore((state) => state.waiting);
  const isLoaded = useSessionStore((state) => state.sessions[serverId]?.agents.has(agentId));
  useEffect(() => {
    if (isLoaded) showLeftMessages(serverId, agentId);
  }, [agentId, isLoaded, serverId, waiting]);
  return uploading ? outboxProgress(uploading) : null;
}
