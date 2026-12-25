import { useCallback } from "react";
import { useHostSchedules } from "@/hooks/use-schedules";
import { usePluginCatalogStatus } from "@/plugins/registry";
import { useSessionStore } from "@/stores/session-store";
import { useSideTopicsStore } from "@/side-topics/store";
import { lastSeenKey, useLastSeenStore } from "./store";

/**
 * Heartbeats, side topics and plugin pills come from the host once per connection, after the chat
 * is drawn. Until they are all here the phone's status line keeps the room it had in this chat, so
 * the end of the chat does not move when they arrive.
 */
export function useStatusLineRoom(
  serverId: string,
  agentId: string,
): { keepsRoom: boolean; saveShown: (isShown: boolean) => void } {
  const key = lastSeenKey(serverId, agentId);
  const wasShown = useLastSeenStore((state) => state.chats[key]?.line === true);
  const isHostKnown = useSessionStore((state) => Boolean(state.sessions[serverId]?.serverInfo));
  const { loadState, isError } = useHostSchedules(serverId);
  const topics = useSideTopicsStore((state) => state.hosts[serverId]?.status);
  const plugins = usePluginCatalogStatus(serverId);
  const isSettled =
    isHostKnown &&
    (loadState.status === "loaded" || isError) &&
    topics !== "loading" &&
    topics !== "offline" &&
    plugins !== "loading";
  const saveShown = useCallback(
    (isShown: boolean) => {
      if (!isSettled) return;
      useLastSeenStore.getState().save(key, { line: isShown || undefined });
    },
    [isSettled, key],
  );
  return { keepsRoom: wasShown && !isSettled, saveShown };
}
