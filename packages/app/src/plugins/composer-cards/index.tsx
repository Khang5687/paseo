import type { PluginComposerCardContribution } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useIsCompactFormFactor } from "@/constants/layout";
import { toErrorMessage } from "@/utils/error-messages";
import { useIsTyping } from "@/utils/typing-in-chat";
import { PluginChatItemHost } from "../chat-item-host";
import { useInstalledPlugins } from "../registry";
import type { InstalledPlugin } from "../types";
import { cardFailed, forgetCardFailure } from "./failed-cards";
import { cardIsShown, cardPlace, keepCards, useCardPlace } from "./place";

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
  const hasFailed = useRef(false);
  const place = useMemo(() => {
    const own = cardPlace(chat, id);
    // A crashed card has nothing to open, so it leaves the card he has open alone.
    return { ...own, open: () => (hasFailed.current ? undefined : own.open()) };
  }, [chat, id]);
  const placeState = useCardPlace(chat, id);
  const isTyping = useIsTyping({ serverId: plugin.serverId, agentId, field: "messageBox" });
  // On a phone a card that comes up takes the chat from under his typing. Its plugin's pill says
  // meanwhile that it is there; without one the card would be out of sight, so it does not wait.
  const waits =
    useIsCompactFormFactor() &&
    isTyping &&
    plugin.composerPillItems.some(({ asksUser }) => asksUser === true);
  const isOpen = placeState === "shown" || (placeState === "next" && !waits);
  useLayoutEffect(() => {
    if (!isOpen) return;
    // It can still ask for the place, and there is nothing to draw there.
    if (hasFailed.current) place.close();
    else cardIsShown(chat, id);
  }, [chat, id, isOpen, place]);

  const handleFailed = useCallback(
    (error: unknown) => {
      hasFailed.current = true;
      cardFailed({ chat, id, plugin: plugin.id, error: toErrorMessage(error) });
      place.close();
    },
    [chat, id, place, plugin.id],
  );
  // Runs before the new installation draws, which may fail again.
  useLayoutEffect(
    () => () => {
      hasFailed.current = false;
      forgetCardFailure(chat, id);
    },
    [chat, Component, id, plugin],
  );

  const target = useMemo(
    () => ({ workspaceId, agentId, isOpen, ...place }),
    [agentId, isOpen, place, workspaceId],
  );
  return (
    <PluginChatItemHost
      plugin={plugin}
      target={target}
      Component={Component}
      onFailed={handleFailed}
    />
  );
}
