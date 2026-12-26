import {
  useAgent,
  useWorkspaceLayout,
  type PluginChatFooterItemProps,
  type PluginNeedsYouItemProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { SendCard } from "../shared/approval";
import { APP_BUBBLES } from "./app-icons";
import type { OpenFile } from "./attachments";
import { useDraft, useOpenCard } from "./card-memory";
import { DoneLine, FoldedLine, SendCardView } from "./send-card";
import { makeStyles } from "./styles";
import { useCards } from "./use-cards";
import { isDone } from "./wording";

/** The sends one chat asked for, above its message box: one in full, the others as a line each. */
export function ChatCards({ agentId, theme, layout }: PluginChatFooterItemProps) {
  const { cards, now } = useCards();
  const workspaceId = useAgent(agentId)?.workspaceId;
  const mine = cards.filter((card) => card.agentId === agentId);
  const { openId, open } = useOpenCard(mine.filter((card) => !isDone(card)).map((card) => card.id));
  const full = mine.find((card) => card.id === openId);
  const draft = useDraft(openId ?? "");
  if (mine.length === 0) return null;
  // While he types, the keyboard leaves room for this one card only.
  const lines = draft === undefined ? mine.filter((card) => card !== full) : [];
  const styles = makeStyles(theme, layout.compact);
  const draw = (openFile: OpenFile) => (
    <View style={styles.stack}>
      {lines.length > 0 ? (
        <ScrollView nestedScrollEnabled style={styles.lines} contentContainerStyle={styles.linesContent}>
          {lines.map((card) =>
            isDone(card) ? (
              <DoneLine key={card.id} card={card} now={now} styles={styles} />
            ) : (
              <FoldedLine key={card.id} card={card} now={now} styles={styles} onOpen={() => open(card.id)} />
            ),
          )}
        </ScrollView>
      ) : null}
      {full ? (
        <SendCardView
          key={full.id}
          card={full}
          now={now}
          theme={theme}
          compact={layout.compact}
          openFile={openFile}
          onFold={() => open(null)}
        />
      ) : null}
    </View>
  );
  return workspaceId ? <WithFiles workspaceId={workspaceId}>{draw}</WithFiles> : draw(null);
}

/** Every send on this host that still needs him, in Needs you. */
export function NeedsYouCards({ theme, layout, navigation }: PluginNeedsYouItemProps) {
  const { cards, now } = useCards();
  const open = cards.filter((card) => !isDone(card));
  return (
    <View style={makeStyles(theme, layout.compact).page}>
      {open.map((card, index) => (
        <NeedsYouCard
          key={card.id}
          card={card}
          above={open.slice(0, index).map(({ digest }) => digest).join()}
          now={now}
          theme={theme}
          layout={layout}
          navigation={navigation}
        />
      ))}
    </View>
  );
}

function NeedsYouCard({
  card,
  above,
  now,
  theme,
  layout,
  navigation,
}: Pick<PluginNeedsYouItemProps, "theme" | "layout" | "navigation"> & {
  card: SendCard;
  /** Names the cards over this one. When it changes, this one moved. */
  above: string;
  now: number;
}) {
  const agent = useAgent(card.agentId ?? "");
  const styles = makeStyles(theme, layout.compact, APP_BUBBLES[card.platform]);
  const draw = (openFile: OpenFile) => (
    <SendCardView
      card={card}
      now={now}
      theme={theme}
      compact={layout.compact}
      openFile={openFile}
      onFold={null}
      place={above}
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
