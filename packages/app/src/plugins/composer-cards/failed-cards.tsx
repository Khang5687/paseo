import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { create } from "zustand";
import { useShallow } from "zustand/shallow";
import { ComposerTrackPill, ComposerTrackRow } from "@/composer/tracks";

interface FailedCard {
  chat: string;
  id: string;
  plugin: string;
  error: string;
}

/** Cards on the screen that threw. A crashed card draws nothing, so it takes no room from the chat. */
const useFailures = create<{ cards: readonly FailedCard[] }>(() => ({ cards: [] }));

export function cardFailed(card: FailedCard): void {
  // A card that crashes while it is updated tells it twice: once per try.
  forgetCardFailure(card.chat, card.id);
  useFailures.setState(({ cards }) => ({ cards: [...cards, card] }));
}

/** A card that is gone, or is tried again. */
export function forgetCardFailure(chat: string, id: string): void {
  useFailures.setState(({ cards }) => {
    const others = cards.filter((card) => card.chat !== chat || card.id !== id);
    return others.length === cards.length ? { cards } : { cards: others };
  });
}

export function useHasFailedComposerCards(serverId: string, agentId: string): boolean {
  const chat = `${serverId}:${agentId}`;
  return useFailures(({ cards }) => cards.some((card) => card.chat === chat));
}

/** Says above the message box that a plugin's card crashed; the list has the error. */
export function FailedComposerCardsPill({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}) {
  const { t } = useTranslation();
  const chat = `${serverId}:${agentId}`;
  const failed = useFailures(useShallow(({ cards }) => cards.filter((card) => card.chat === chat)));
  const text = t("message.pluginCardFailed");
  const segments = useMemo(() => [{ bucket: "failed" as const, text }], [text]);
  if (failed.length === 0) return null;
  return (
    <ComposerTrackPill
      testID="plugin-card-failed"
      segments={segments}
      panelTitle={text}
      panelStatus={null}
    >
      {failed.map(({ id, plugin, error }) => (
        <ComposerTrackRow key={id}>
          <Text style={styles.error}>{`${plugin}: ${error}`}</Text>
        </ComposerTrackRow>
      ))}
    </ComposerTrackPill>
  );
}

const styles = StyleSheet.create((theme) => ({
  error: { flexShrink: 1, fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
}));
