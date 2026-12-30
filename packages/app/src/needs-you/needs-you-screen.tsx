import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { MovedPressGuard } from "@/components/ui/moved-press-guard";
import { PressHighlight } from "@/components/ui/press-highlight";
import { MenuHeader } from "@/components/headers/menu-header";
import { PluginNeedsYouItems, usePluginNeedsYouCount } from "@/plugins/needs-you-items";
import { PluginNeedsYouLinks } from "@/plugins/needs-you-links";
import { usePageGutter } from "@/styles/page-gutter";
import { ChatListNotice, NeedsYouChatSection, NeedsYouFooter } from "./chat-cards";
import { chatLabel, type HeldQuestionsChat } from "./model";
import {
  getNeedsYouScroll,
  openChatFromCard,
  rememberNeedsYouScroll,
  useForgetNeedsYouLeftFor,
} from "./open";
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
  const scroll = useKeptScroll();
  const contentStyle = usePageGutter(styles.scrollContent);
  useForgetNeedsYouLeftFor();
  // Back where he left it further down, he sees the chats there: they are all needed at once.
  const isAtTop = scroll.contentOffset.y === 0;
  const shown = useFirstPage(chats.length, isCompact && isAtTop ? PHONE_FIRST_PAGE : chats.length);
  const { total, answered } = useMemo(() => countAnswers(chats, answerFor), [answerFor, chats]);
  // Only old to-dos: nothing waits, and their folded line stays under the notice.
  const empty = chats.length === 0 && todos.every((row) => row.todo.old) && pluginCount === 0;

  return (
    <MovedPressGuard style={styles.container} testID="needs-you-screen">
      <MenuHeader title={t("needsYou.title")} rightContent={watchColumnShowButton} />
      <ScrollView
        {...scroll}
        style={styles.scroll}
        contentContainerStyle={contentStyle}
        keyboardShouldPersistTaps="handled"
      >
        <PluginNeedsYouLinks />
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
    </MovedPressGuard>
  );
}

/** Opens the page where he left it, and remembers where he is (`open.ts`). */
function useKeptScroll() {
  const ref = useRef<ScrollView>(null);
  const [contentOffset] = useState(() => ({ x: 0, y: getNeedsYouScroll() }));
  // The web ignores `contentOffset`; there the list is laid out by now.
  useLayoutEffect(() => {
    if (isWeb && contentOffset.y > 0) ref.current?.scrollTo({ ...contentOffset, animated: false });
  }, [contentOffset]);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    // The web reports the end of a scroll 100 ms later; a list that is gone by then says 0.
    if (ref.current) rememberNeedsYouScroll(event.nativeEvent.contentOffset.y);
  }, []);
  return { ref, contentOffset, onScroll, scrollEventThrottle: 32 };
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
    openChatFromCard({ serverId: chat.serverId, workspaceId: chat.workspaceId });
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
