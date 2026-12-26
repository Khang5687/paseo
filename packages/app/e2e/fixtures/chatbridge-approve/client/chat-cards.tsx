import {
  useAgent,
  useWorkspaceLayout,
  type PluginChatFooterItemProps,
  type PluginNeedsYouItemProps,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { SendCard } from "../shared/approval";
import type { OpenFile } from "./attachments";
import { SendCardView } from "./send-card";
import { makeStyles } from "./styles";
import { useCards } from "./use-cards";
import { isDone } from "./wording";

/** The sends one chat asked for, above its message box. The oldest open one shows in full. */
export function ChatCards({ agentId, theme, layout }: PluginChatFooterItemProps) {
  const { cards, now } = useCards();
  const workspaceId = useAgent(agentId)?.workspaceId;
  const mine = cards.filter((card) => card.agentId === agentId);
  if (mine.length === 0) return null;
  const first = mine.find((card) => !isDone(card));
  const draw = (openFile: OpenFile) => (
    <View style={makeStyles(theme, layout.compact, "").stack}>
      {mine.map((card) => (
        <SendCardView
          key={card.id}
          card={card}
          now={now}
          theme={theme}
          compact={layout.compact}
          openFile={openFile}
          foldedAtFirst={card !== first}
        />
      ))}
    </View>
  );
  return workspaceId ? <WithFiles workspaceId={workspaceId}>{draw}</WithFiles> : draw(null);
}

/** Every send on this host, in Needs you. */
export function NeedsYouCards({ theme, layout, navigation }: PluginNeedsYouItemProps) {
  const { cards, now } = useCards();
  return (
    <View style={makeStyles(theme, layout.compact, "").page}>
      {cards.map((card) => (
        <NeedsYouCard key={card.id} card={card} now={now} theme={theme} layout={layout} navigation={navigation} />
      ))}
    </View>
  );
}

function NeedsYouCard({
  card,
  now,
  theme,
  layout,
  navigation,
}: Pick<PluginNeedsYouItemProps, "theme" | "layout" | "navigation"> & { card: SendCard; now: number }) {
  const agent = useAgent(card.agentId ?? "");
  const styles = makeStyles(theme, layout.compact, card.platform);
  const draw = (openFile: OpenFile) => (
    <SendCardView
      card={card}
      now={now}
      theme={theme}
      compact={layout.compact}
      openFile={openFile}
      foldedAtFirst={null}
    />
  );
  return (
    <View style={styles.pageCard}>
      {agent ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open the chat that asked"
          disabled={!navigation}
          onPress={() => navigation?.openAgent({ agentId: agent.id })}
          style={styles.link}
          testID="send-card-chat"
        >
          <Text numberOfLines={1} style={styles.linkText}>
            {`From ${agent.title ?? "a chat"}`}
          </Text>
          {navigation ? <Icon name="ArrowUpRight" size={15} color={styles.muted.color} /> : null}
        </Pressable>
      ) : null}
      {agent && navigation ? (
        <WithFiles
          workspaceId={agent.workspaceId}
          onOpened={() => navigation.openWorkspace({ workspaceId: agent.workspaceId })}
        >
          {draw}
        </WithFiles>
      ) : (
        draw(null)
      )}
    </View>
  );
}

/** Opens the host's own copy of a file, the one that goes out, as a tab in the chat's workspace. */
function WithFiles({
  workspaceId,
  onOpened,
  children,
}: {
  workspaceId: string;
  onOpened?: () => void;
  children: (openFile: OpenFile) => ReactNode;
}) {
  const tabs = useWorkspaceLayout(workspaceId);
  return children((path) => {
    tabs.open({ panelId: "paseo/file", params: { path } });
    onOpened?.();
  });
}
