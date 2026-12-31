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
import { APP_BUBBLES } from "./app-icons";
import type { OpenFile } from "./attachments";
import { useOpenPlace, type OpenPlace } from "./open-place";
import { SendCardView } from "./send-card";
import { makeStyles } from "./styles";
import { useCards } from "./use-cards";
import { useChatSends } from "./use-chat-sends";
import { needsHim } from "./wording";

/** The Sends page. */
export const SENDS_SCREEN = "sends";

/** The one send of this chat that needs his tap, above its message box. The others are in the pill. */
export function ChatCards({ agentId, theme, layout, openScreen, ...place }: PluginChatFooterItemProps & OpenPlace) {
  const { full, needs, ready, opened, foldAll, now, skew } = useChatSends(agentId);
  const { isMine, isPicked } = useOpenPlace(agentId, place, { ready, hasCard: full !== undefined, needs });
  const workspaceId = useAgent(agentId)?.workspaceId;
  if (!full || !isMine) return null;
  const styles = makeStyles(theme, layout.compact);
  const draw = (openFile: OpenFile) => (
    <View style={styles.stack}>
      <SendCardView
        key={full.id}
        card={full}
        now={now}
        skew={skew}
        theme={theme}
        compact={layout.compact}
        openFile={openFile}
        onFold={() => {
          place.fold?.();
          foldAll();
        }}
        opened={opened && isPicked}
        onPage={() => openScreen({ screenId: SENDS_SCREEN })}
      />
    </View>
  );
  return workspaceId ? <WithFiles workspaceId={workspaceId}>{draw}</WithFiles> : draw(null);
}

/** Every send on this host that needs him now, in Needs you. */
export function NeedsYouCards({ theme, layout, navigation, openScreen }: PluginNeedsYouItemProps) {
  const { cards, now, skew } = useCards();
  const open = cards.filter(needsHim);
  const styles = makeStyles(theme, layout.compact);
  return (
    <View style={styles.page}>
      {open.map((card, index) => (
        <CardWithChat
          key={card.id}
          card={card}
          above={open.slice(0, index).map(({ digest }) => digest).join()}
          now={now}
          skew={skew}
          theme={theme}
          layout={layout}
          navigation={navigation}
          onPage={() => openScreen({ screenId: SENDS_SCREEN })}
        />
      ))}
    </View>
  );
}

/** A card outside its chat, under the way to that chat. */
export function CardWithChat({
  card,
  above,
  now,
  skew,
  theme,
  layout,
  navigation,
  onFold = null,
  onPage,
}: Pick<PluginNeedsYouItemProps, "theme" | "layout" | "navigation"> & {
  card: SendCard;
  /** Names the cards over this one. When it changes, this one moved. */
  above: string;
  now: number;
  skew: number;
  onFold?: (() => void) | null;
  onPage: (() => void) | null;
}) {
  const agent = useAgent(card.agentId ?? "");
  const styles = makeStyles(theme, layout.compact, APP_BUBBLES[card.platform]);
  const draw = (openFile: OpenFile) => (
    <SendCardView
      card={card}
      now={now}
      skew={skew}
      theme={theme}
      compact={layout.compact}
      openFile={openFile}
      onFold={onFold}
      onPage={onPage}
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
