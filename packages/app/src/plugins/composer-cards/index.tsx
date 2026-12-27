import type { PluginComposerCardContribution } from "@getpaseo/plugin/client";
import { useEffect, useMemo } from "react";
import { PluginChatItemHost } from "../chat-item-host";
import { useInstalledPlugins } from "../registry";
import type { InstalledPlugin } from "../types";
import { cardPlace, keepCards, useIsCardOpen } from "./place";

/**
 * Plugin cards pinned above the message box of one agent's tab, in registration order. The composer
 * bounds their height together and adds no spacing, so cards that draw nothing leave no gap. One of
 * them is open at a time, as far as each asks for the place.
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
        .flatMap((plugin) =>
          (plugin.composerCards ?? []).map((card) => ({
            id: `${plugin.id}/${card.id}`,
            plugin,
            card,
          })),
        ),
    [installed, serverId],
  );
  const chat = `${serverId}:${agentId}`;
  useEffect(() => keepCards(chat, new Set(cards.map(({ id }) => id))), [cards, chat]);
  return cards.map(({ id, plugin, card }) => (
    <ComposerCard
      key={`${id}:${agentId}`}
      id={id}
      chat={chat}
      plugin={plugin}
      Component={card.Component}
      workspaceId={workspaceId}
      agentId={agentId}
    />
  ));
}

function ComposerCard({
  id,
  chat,
  plugin,
  Component,
  workspaceId,
  agentId,
}: {
  id: string;
  chat: string;
  plugin: InstalledPlugin;
  Component: PluginComposerCardContribution["Component"];
  workspaceId: string;
  agentId: string;
}) {
  const isOpen = useIsCardOpen(chat, id);
  const place = useMemo(() => cardPlace(chat, id), [chat, id]);
  const target = useMemo(
    () => ({ workspaceId, agentId, isOpen, ...place }),
    [agentId, isOpen, place, workspaceId],
  );
  return (
    <PluginChatItemHost
      plugin={plugin}
      target={target}
      Component={Component}
      onFailed={place.close}
    />
  );
}
