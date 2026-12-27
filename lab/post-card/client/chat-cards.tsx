import {
  useAgent,
  useWorkspaceLayout,
  type PluginChatFooterItemProps,
  type PluginNeedsYouItemProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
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
  const { openId, opened, show } = useOpenPost(
    open.map((card) => card.id),
    open.filter(needsHim).map((card) => card.id),
  );
  const full = mine.find((card) => card.id === openId);
  const { typing } = usePostMemory(full ? editKey(full) : "");
  if (mine.length === 0) return null;
  // While he types, the keyboard leaves room for this one card only.
  const lines = typing === undefined ? mine.filter((card) => card !== full) : [];
  const styles = makePostStyles(theme, layout.compact);
  const place = [full?.id, ...lines.map(({ id }) => id)].join(" ");
  const draw = (openFile: OpenFile) => (
    <View style={styles.stack}>
      {lines.length > 0 ? (
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={styles.lines} contentContainerStyle={styles.linesContent}>
          {lines.map((card) => (
            <PostLine key={card.id} card={card} now={now} place={place} styles={styles} onOpen={() => show(card.id)} />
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
          opened={opened}
        />
      ) : null}
    </View>
  );
  return workspaceId ? <WithFiles workspaceId={workspaceId}>{draw}</WithFiles> : draw(null);
}

/** Every post on this host that needs him, in Needs you. */
export function NeedsYouCards({ theme, layout, navigation }: PluginNeedsYouItemProps) {
  const { cards, now } = useCards();
  const open = cards.filter(needsHim);
  return (
    <View style={makePostStyles(theme, layout.compact).page}>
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
  card: PostCard;
  /** Names the cards over this one. When it changes, this one moved. */
  above: string;
  now: number;
}) {
  const agent = useAgent(card.agentId ?? "");
  const styles = makePostStyles(theme, layout.compact);
  const draw = (openFile: OpenFile) => (
    <PostCardView card={card} now={now} theme={theme} compact={layout.compact} openFile={openFile} onFold={null} place={above} />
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
