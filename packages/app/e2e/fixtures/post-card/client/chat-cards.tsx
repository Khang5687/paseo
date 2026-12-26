import {
  useAgent,
  useWorkspaceLayout,
  type PluginChatFooterItemProps,
  type PluginNeedsYouItemProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { PostCard } from "../shared/post";
import type { OpenFile } from "./files";
import { editKey, useOpenPost, usePostMemory } from "./memory";
import { PostCardView, PostLine } from "./post-card";
import { makePostStyles } from "./post-styles";
import { useCards } from "./use-cards";
import { isDone, needsHim } from "./wording";

/** The posts one chat asked for, above its message box: one in full, the others as a line each. */
export function ChatCards({ agentId, theme, layout }: PluginChatFooterItemProps) {
  const { cards, now } = useCards();
  const workspaceId = useAgent(agentId)?.workspaceId;
  const mine = cards.filter((card) => card.agentId === agentId);
  const open = mine.filter((card) => !isDone(card));
  const { openId, show } = useOpenPost(
    open.map((card) => card.id),
    open.filter(needsHim).map((card) => card.id),
  );
  const full = mine.find((card) => card.id === openId);
  const { typing } = usePostMemory(full ? editKey(full) : "");
  if (mine.length === 0) return null;
  // While he types, the keyboard leaves room for this one card only.
  const lines = typing === undefined ? mine.filter((card) => card !== full) : [];
  const styles = makePostStyles(theme, layout.compact);
  const draw = (openFile: OpenFile) => (
    <View style={styles.stack}>
      {lines.length > 0 ? (
        <ScrollView nestedScrollEnabled style={styles.lines} contentContainerStyle={styles.linesContent}>
          {lines.map((card) => (
            <PostLine key={card.id} card={card} now={now} styles={styles} onOpen={() => show(card.id)} />
          ))}
        </ScrollView>
      ) : null}
      {full ? (
        <PostCardView
          key={full.id}
          card={full}
          now={now}
          theme={theme}
          compact={layout.compact}
          openFile={openFile}
          onFold={() => show(null)}
        />
      ) : null}
    </View>
  );
  return workspaceId ? <WithFiles workspaceId={workspaceId}>{draw}</WithFiles> : draw(null);
}

/** Every post on this host that needs him, in Needs you. */
export function NeedsYouCards({ theme, layout, navigation }: PluginNeedsYouItemProps) {
  const { cards, now } = useCards();
  return (
    <View style={makePostStyles(theme, layout.compact).page}>
      {cards.filter(needsHim).map((card) => (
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
}: Pick<PluginNeedsYouItemProps, "theme" | "layout" | "navigation"> & { card: PostCard; now: number }) {
  const agent = useAgent(card.agentId ?? "");
  const styles = makePostStyles(theme, layout.compact);
  const [top, setTop] = useState(0);
  const draw = (openFile: OpenFile) => (
    <PostCardView card={card} now={now} theme={theme} compact={layout.compact} openFile={openFile} onFold={null} place={top} />
  );
  return (
    <View style={styles.pageCard} onLayout={(event) => setTop(event.nativeEvent.layout.y)}>
      {agent ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open the chat that asked"
          disabled={!navigation}
          onPress={() => navigation?.openAgent({ agentId: agent.id })}
          style={styles.link}
          testID="post-card-chat"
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

/** Opens the host's own copy of a file, the one he approves, as a tab in the chat's workspace. */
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
