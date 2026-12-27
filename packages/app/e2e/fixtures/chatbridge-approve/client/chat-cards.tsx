import {
  useAgent,
  useWorkspaceLayout,
  type PluginChatFooterItemProps,
  type PluginNeedsYouItemProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { SendCard } from "../shared/approval";
import { APP_BUBBLES } from "./app-icons";
import type { OpenFile } from "./attachments";
import { useDraft, useOpenCard } from "./card-memory";
import { DoneLine, FoldedLine, SendCardView } from "./send-card";
import { makeStyles } from "./styles";
import { useCards } from "./use-cards";
import { needsHim } from "./wording";

/** The Sends page. */
export const SENDS_SCREEN = "sends";

/** The sends one chat asked for, above its message box: one in full, the others as a line each. */
export function ChatCards({ agentId, theme, layout, openScreen }: PluginChatFooterItemProps) {
  const { cards, now, skew } = useCards();
  const workspaceId = useAgent(agentId)?.workspaceId;
  const mine = cards.filter((card) => card.agentId === agentId);
  // What goes out by itself is one line until he opens it. The countdown shows in full, also after he folded the ask.
  const { openKey, opened, open } = useOpenCard(
    mine.filter((card) => card.state !== "sent").map((card) => ({ key: keyOf(card), quiet: !needsHim(card) })),
  );
  const chosen = mine.find((card) => keyOf(card) === openKey);
  // His tap on Send is done with the card, so it folds at once. It keeps its turn: the next one must not come up
  // under his finger. Trouble opens it again.
  const full = chosen?.state === "sending" && !opened ? undefined : chosen;
  const draft = useDraft(full?.id ?? "");
  const [allLines, setAllLines] = useState(false);
  if (mine.length === 0) return null;
  // While he types, the keyboard leaves room for this one card only.
  const lines = draft === undefined ? mine.filter((card) => card !== full).sort(byWeight) : [];
  const styles = makeStyles(theme, layout.compact);
  // Whole lines only: one cut in half, or none at all, is one he misses.
  const room = full && layout.compact ? 2 : 3;
  const short = allLines || lines.length <= room ? lines : lines.slice(0, room - 1);
  const place = [full?.id, ...short.map(({ id }) => id)].join(" ");
  const draw = (openFile: OpenFile) => (
    <View style={styles.stack}>
      {lines.length > 0 ? (
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={styles.lines} contentContainerStyle={styles.linesContent}>
          {short.map((card) =>
            card.state === "sent" ? (
              <DoneLine key={card.id} card={card} now={now} styles={styles} />
            ) : (
              <FoldedLine key={card.id} card={card} now={now} place={place} styles={styles} onOpen={() => open(keyOf(card))} />
            ),
          )}
          {short.length < lines.length ? (
            <Pressable accessibilityRole="button" onPress={() => setAllLines(true)} style={styles.line} testID="send-card-more-lines">
              <Text style={styles.lineText}>{`${lines.length - short.length} more`}</Text>
              <View style={styles.iconButton}>
                <Icon name="ChevronUp" size={20} color={styles.muted.color} />
              </View>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : null}
      {full ? (
        <SendCardView
          key={full.id}
          card={full}
          now={now}
          skew={skew}
          theme={theme}
          compact={layout.compact}
          openFile={openFile}
          onFold={() => open(null)}
          opened={opened}
          onPage={() => openScreen({ screenId: SENDS_SCREEN })}
        />
      ) : null}
    </View>
  );
  return workspaceId ? <WithFiles workspaceId={workspaceId}>{draw}</WithFiles> : draw(null);
}

const keyOf = (card: SendCard): string => (card.state === "holding" ? `${card.id} holding` : card.id);

/** What a tap on Send just did comes first, then what needs him: the last lines can be behind "2 more". */
const weight = (card: SendCard): number => (card.state === "sent" ? 0 : needsHim(card) ? 1 : 2);
const byWeight = (a: SendCard, b: SendCard): number => weight(a) - weight(b) || (a.state === "sent" ? b.stateAt - a.stateAt : 0);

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
