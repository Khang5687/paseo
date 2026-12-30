import { useCallback, type ComponentProps, type ReactElement } from "react";
import { ComposerStatusLine } from "@/composer/status-line";
import { usePluginCatalogStatus } from "@/plugins/registry";
import { useAreHeartbeatsSettled } from "@/schedules/live-heartbeats";
import { useSessionStore } from "@/stores/session-store";
import { useSideTopicsStore } from "@/side-topics/store";
import { lastSeenKey, useLastSeenStore } from "./store";

/**
 * The phone's status line above an agent's message box. Heartbeats, side topics and plugin pills
 * come from the host once per connection, after the chat is drawn. Until they are all here the
 * line keeps the room it had in this chat, so the end of the chat does not move when they arrive.
 */
export function AgentStatusLine({
  serverId,
  agentId,
  ...line
}: Pick<ComponentProps<typeof ComposerStatusLine>, "children" | "trailing" | "isTrailingLate"> & {
  serverId: string;
  agentId: string;
}): ReactElement {
  const key = lastSeenKey(serverId, agentId);
  const wasShown = useLastSeenStore((state) => state.chats[key]?.line === true);
  const isHostKnown = useSessionStore((state) => Boolean(state.sessions[serverId]?.serverInfo));
  const areHeartbeatsSettled = useAreHeartbeatsSettled(serverId);
  const topics = useSideTopicsStore((state) => state.hosts[serverId]?.status);
  const plugins = usePluginCatalogStatus(serverId);
  const isSettled =
    isHostKnown &&
    areHeartbeatsSettled &&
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
  return (
    <ComposerStatusLine {...line} keepsRoom={wasShown && !isSettled} onShownChange={saveShown} />
  );
}
