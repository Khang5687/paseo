import { useCallback, useMemo, type ReactElement } from "react";
import { ScrollView, Text, View } from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useIsCompactFormFactor } from "@/constants/layout";
import { PressHighlight } from "@/components/ui/press-highlight";
import { MenuHeader } from "@/components/headers/menu-header";
import { PluginNeedsYouItems, usePluginNeedsYouCount } from "@/plugins/needs-you-items";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { ChatListNotice, NeedsYouChatSection, NeedsYouFooter } from "./chat-cards";
import { chatLabel, type HeldQuestionsChat } from "./model";
import { OwnerTodosSection } from "./owner-todos";
import { countAnswers, useAnswerFor } from "./send-every-chat";
import { useAnswerableChats, useHeldQuestionChats, useOwnerTodos } from "./use-needs-you";
import { useFirstPage } from "./use-first-page";
import { WatchColumnShowButton } from "./watch-column";

const watchColumnShowButton = <WatchColumnShowButton />;

/** The chats that cover a phone's screen. */
const PHONE_FIRST_PAGE = 3;

/**
 * Needs you (owner decisions Q91, Q98, Q107): every chat waiting on the owner, the longest
 * waiting first, with the cards to answer it here. One Send sends each chat its own answers.
 */
export function NeedsYouScreen(): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) return <View style={styles.container} />;
  return <NeedsYouScreenContent />;
}

function NeedsYouScreenContent(): ReactElement {
  const { t } = useTranslation();
  const chats = useAnswerableChats();
  const todos = useOwnerTodos();
  const pluginCount = usePluginNeedsYouCount();
  const answerFor = useAnswerFor();
  const isCompact = useIsCompactFormFactor();
  const shown = useFirstPage(chats.length, isCompact ? PHONE_FIRST_PAGE : chats.length);
  const { total, answered } = useMemo(() => countAnswers(chats, answerFor), [answerFor, chats]);
  // Only old to-dos: nothing waits, and their folded line stays under the notice.
  const empty = chats.length === 0 && todos.every((row) => row.todo.old) && pluginCount === 0;

  return (
    <View style={styles.container} testID="needs-you-screen">
      <MenuHeader title={t("needsYou.title")} rightContent={watchColumnShowButton} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {empty ? null : <Text style={styles.subtitle}>{t("needsYou.subtitle")}</Text>}
        <View style={empty ? styles.emptyNotice : null}>
          <ChatListNotice empty={empty} />
        </View>
        {chats.slice(0, shown).map((chat) => (
          <NeedsYouChatSection key={chat.key} chat={chat} answerFor={answerFor} />
        ))}
        {/* What comes after the chats waits for the last of them, or it would jump down. */}
        {shown === chats.length ? (
          <>
            {todos.length > 0 ? <OwnerTodosSection rows={todos} /> : null}
            <PluginNeedsYouItems />
            <HeldQuestionLines />
          </>
        ) : null}
      </ScrollView>
      {total > 0 ? (
        <NeedsYouFooter chats={chats} answerFor={answerFor} total={total} answered={answered} />
      ) : null}
    </View>
  );
}

/**
 * One gray line per chat that holds questions for later (owner decision Q244): not waiting, not
 * counted, but named so the questions coming back are no surprise. Tapping opens the chat.
 */
function HeldQuestionLines(): ReactElement | null {
  const chats = useHeldQuestionChats();
  if (chats.length === 0) return null;
  return (
    <View style={styles.heldList} testID="needs-you-held">
      {chats.map((chat) => (
        <HeldQuestionLine key={chat.key} chat={chat} />
      ))}
    </View>
  );
}

function HeldQuestionLine({ chat }: { chat: HeldQuestionsChat }): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const handleOpen = useCallback(() => {
    navigateToWorkspace({ serverId: chat.serverId, workspaceId: chat.workspaceId });
  }, [chat.serverId, chat.workspaceId]);
  const values = { chat: chatLabel(chat), count: chat.count };
  // A phone has no room for the reason; the chat's own pill says it.
  const text =
    chat.reason && !isCompact
      ? t("needsYou.heldReason", { ...values, reason: chat.reason })
      : t("needsYou.held", values);
  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={handleOpen}
      style={styles.heldLine}
      highlightStyle={styles.heldLinePressed}
      testID={`needs-you-held-${chat.workspaceId}`}
    >
      <Text style={styles.heldText} numberOfLines={1}>
        {text}
      </Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.canvas,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    gap: theme.spacing[4],
    paddingHorizontal: { xs: theme.spacing[3], md: theme.spacing[6] },
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  subtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  emptyNotice: {
    alignItems: "center",
    paddingTop: theme.spacing[8],
  },
  heldList: {
    gap: theme.spacing[1],
  },
  heldLine: {
    minHeight: 32,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  heldLinePressed: {
    backgroundColor: theme.colors.surface2,
  },
  heldText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
