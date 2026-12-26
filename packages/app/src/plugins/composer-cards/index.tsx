import { useMemo } from "react";
import { PluginChatItemHost } from "../chat-item-host";
import { useInstalledPlugins } from "../registry";

/**
 * Plugin cards pinned above the message box of one agent's tab, in registration order. The composer
 * bounds their height together and adds no spacing, so cards that draw nothing leave no gap.
 */
export function PluginComposerCards({
  serverId,
  workspaceId,
  agentId,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
}) {
  const installed = useInstalledPlugins();
  const cards = useMemo(
    () =>
      installed
        .filter((plugin) => plugin.serverId === serverId)
        .flatMap((plugin) => (plugin.composerCards ?? []).map((card) => ({ plugin, card }))),
    [installed, serverId],
  );
  const target = useMemo(() => ({ workspaceId, agentId }), [agentId, workspaceId]);
  return cards.map(({ plugin, card }) => (
    <PluginChatItemHost
      key={`${plugin.id}/${card.id}:${agentId}`}
      plugin={plugin}
      target={target}
      Component={card.Component}
    />
  ));
}
