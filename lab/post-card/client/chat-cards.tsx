import {
  useAgent,
  useWorkspaceLayout,
  type PluginChatFooterItemProps,
  type PluginNeedsYouItemProps,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { PostCard } from "../shared/post";
import { useOpenPlace, type OpenPlace } from "./copied/open-place";
import type { OpenFile } from "./files";
import { PostCardView } from "./post-card";
import { makePostStyles } from "./post-styles";
import { useCards } from "./use-cards";
import { useChatPosts } from "./use-chat-posts";
import { needsHim } from "./wording";

/** The one post of this chat that needs his tap, above its message box. The others are in the pill. */
export function ChatCards({ agentId, theme, layout, ...place }: PluginChatFooterItemProps & OpenPlace) {
  const { full, needs, ready, opened, foldAll, now } = useChatPosts(agentId);
  const { isMine, isPicked } = useOpenPlace(agentId, place, { ready, hasCard: full !== undefined, needs });
  const workspaceId = useAgent(agentId)?.workspaceId;
  if (!full || !isMine) return null;
  const styles = makePostStyles(theme, layout.compact);
  const draw = (openFile: OpenFile) => (
    <View style={styles.stack}>
      <PostCardView
        key={full.id}
        card={full}
        now={now}
        theme={theme}
        compact={layout.compact}
        openFile={openFile}
        onFold={() => {
          place.fold?.();
          foldAll();
        }}
        opened={opened && isPicked}
      />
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
