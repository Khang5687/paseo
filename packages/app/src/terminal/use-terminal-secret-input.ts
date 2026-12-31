import { useCallback, useMemo, useSyncExternalStore } from "react";
import { queryClient } from "@/data/query-client";
import {
  buildTerminalsQueryKey,
  type ListTerminalsPayload,
} from "@/screens/workspace/terminals/state";

function subscribeToQueryCache(onChange: () => void): () => void {
  return queryClient.getQueryCache().subscribe(onChange);
}

/**
 * Whether the program in this terminal reads a hidden line now (echo off, from the host's pty).
 * Read from the workspace's terminal list, which `terminals_changed` keeps current; a host
 * without the reading never sets it.
 */
export function useTerminalSecretInput(input: {
  serverId: string;
  workspaceDirectory: string | null;
  workspaceId: string;
  terminalId: string;
}): boolean {
  const { serverId, workspaceDirectory, workspaceId, terminalId } = input;
  const queryKey = useMemo(
    () => buildTerminalsQueryKey(serverId, workspaceDirectory, workspaceId || null),
    [serverId, workspaceDirectory, workspaceId],
  );
  const read = useCallback(
    () =>
      queryClient
        .getQueryData<ListTerminalsPayload>(queryKey)
        ?.terminals.some(
          (terminal) => terminal.id === terminalId && terminal.secretInput === true,
        ) === true,
    [queryKey, terminalId],
  );
  return useSyncExternalStore(subscribeToQueryCache, read, read);
}
