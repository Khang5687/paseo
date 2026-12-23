import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PermissionRequestCard } from "@/agent-stream/view";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useCompactTimeAgo } from "@/hooks/use-time-ago";
import { buildAnswerMessage, buildCopyAnswersText } from "@/questions/answer-message";
import { CopyAnswersButton } from "@/questions/copy-answers-button";
import { QuestionCard } from "@/questions/question-card";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { firstAndMore } from "./command-steps";
import { chatLabel, openChatInput, type AnswerFor, type NeedsYouChat } from "./model";
import { useSendEveryChat } from "./send-every-chat";
import { useChatListState } from "./use-needs-you";

/**
 * What the list says about itself: "Loading" until every host sent its chats, which hosts are
 * away, and "Nothing is waiting" only when that is known to be true (`empty`: nothing to show).
 */
export function ChatListNotice({ empty }: { empty: boolean }): ReactElement | null {
  const { t } = useTranslation();
  const { whenEmpty, away } = useChatListState();
  return (
    <>
      {empty && whenEmpty === "loading" ? (
        <Text style={styles.notice} testID="needs-you-loading">
          {t("needsYou.loading")}
        </Text>
      ) : null}
      {away.length > 0 ? (
        <Text style={styles.notice} testID="needs-you-away">
          {t("needsYou.hostsAway", { hosts: away.join(", ") })}
        </Text>
      ) : null}
      {empty && whenEmpty === "nothingWaits" ? (
        <Text style={styles.notice} testID="needs-you-empty">
          {t("needsYou.empty")}
        </Text>
      ) : null}
    </>
  );
}

/**
 * One waiting chat with the cards to answer it: on the Needs you page and in the Watch column.
 * In the column (`inColumn`) the title opens the chat, and the button that says so shows only
 * when opening the chat is the one way to answer.
 */
export function NeedsYouChatSection({
  chat,
  answerFor,
  inColumn = false,
}: {
  chat: NeedsYouChat;
  answerFor: AnswerFor;
  inColumn?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(chat.serverId);
  const handleOpen = useCallback(() => {
    navigateToWorkspace(openChatInput(chat));
  }, [chat]);
  const answerable =
    chat.questionGroups.length > 0 ||
    chat.permissions.length > 0 ||
    chat.waitingCommands.length > 0;
  const titles = (
    <>
      <Text style={styles.sectionTitle} numberOfLines={1}>
        {chatHeading(chat)}
      </Text>
      {chat.waitingSince === null ? null : <WaitedLine since={chat.waitingSince} />}
    </>
  );

  return (
    <View style={styles.section} testID={`needs-you-chat-${chat.workspaceId}`}>
      <View style={styles.sectionHead}>
        {inColumn ? (
          <PressHighlight
            accessibilityRole="button"
            onPress={handleOpen}
            style={styles.sectionTitles}
            highlightStyle={styles.titlesPressed}
            testID={`needs-you-title-${chat.workspaceId}`}
          >
            {titles}
          </PressHighlight>
        ) : (
          <View style={styles.sectionTitles}>{titles}</View>
        )}
        {inColumn && answerable ? null : (
          <Button
            variant="ghost"
            size="sm"
            onPress={handleOpen}
            testID={`needs-you-open-${chat.workspaceId}`}
          >
            {t("needsYou.openChat")}
          </Button>
        )}
      </View>
      {chat.questionGroups.flatMap((group) =>
        group.questions.map((question) => (
          <QuestionCard
            key={`${group.agentId}:${question.id}`}
            serverId={chat.serverId}
            agentId={group.agentId}
            question={question}
            answer={answerFor(chat.serverId, group.agentId, question)}
          />
        )),
      )}
      {chat.permissions.map((permission) => (
        <PermissionRequestCard key={permission.key} permission={permission} client={client} />
      ))}
      {chat.waitingCommandNames ? (
        <Text style={styles.sectionMeta} testID={`needs-you-commands-${chat.workspaceId}`}>
          {t("needsYou.commandsWaiting", { commands: firstAndMore(t, chat.waitingCommandNames) })}
        </Text>
      ) : null}
      {answerable ? null : <Text style={styles.sectionMeta}>{t("needsYou.answerInChat")}</Text>}
    </View>
  );
}

/** Its own component, so the clock ticking renders this line and not the cards. */
function WaitedLine({ since }: { since: number }): ReactElement {
  const { t } = useTranslation();
  const date = useMemo(() => new Date(since), [since]);
  return (
    <Text style={styles.sectionMeta}>
      {t("needsYou.waited", { time: useCompactTimeAgo(date) })}
    </Text>
  );
}

/** The one Send, for the chats listed above it. */
export function NeedsYouFooter({
  chats,
  answerFor,
  total,
  answered,
  inColumn = false,
}: {
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  total: number;
  answered: number;
  inColumn?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { sending, send } = useSendEveryChat(answerFor);
  const insets = useSafeAreaInsets();
  const footerStyle = useMemo(
    () => [
      styles.footer,
      inColumn ? styles.footerInColumn : null,
      { paddingBottom: Math.max(insets.bottom, 12) },
    ],
    [inColumn, insets.bottom],
  );

  const handleSend = useCallback(() => void send(chats), [chats, send]);

  const getCopyText = useCallback(() => copyAnswersText(chats, answerFor), [answerFor, chats]);

  return (
    <View style={footerStyle}>
      <Text style={styles.footerText} testID="needs-you-summary">
        {t("needsYou.summary", { answered, total })}
      </Text>
      <View style={styles.footerActions}>
        <CopyAnswersButton
          getText={getCopyText}
          disabled={answered === 0}
          testID="needs-you-copy"
        />
        <Button
          variant="default"
          size="sm"
          disabled={answered === 0}
          loading={sending}
          onPress={handleSend}
          testID="needs-you-send"
        >
          {t("needsYou.send", { count: answered })}
        </Button>
      </View>
    </View>
  );
}

/** What a chat's section heading says; Copy answers uses it as the chat's header line. */
function chatHeading(chat: NeedsYouChat): string {
  return chatLabel(chat);
}

/** What Copy answers copies: the lines `sendEveryChat` would send, under each chat's heading. */
function copyAnswersText(chats: readonly NeedsYouChat[], answerFor: AnswerFor): string | null {
  return buildCopyAnswersText(
    chats.map((chat) => ({
      title: chatHeading(chat),
      messages: chat.questionGroups.map((group) =>
        buildAnswerMessage(group.questions, (question) =>
          answerFor(chat.serverId, group.agentId, question),
        ),
      ),
    })),
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  section: {
    gap: theme.spacing[2],
  },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  sectionTitles: {
    flex: 1,
    minWidth: 0,
  },
  titlesPressed: {
    opacity: 0.6,
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  sectionMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: { xs: theme.spacing[3], md: theme.spacing[6] },
    paddingVertical: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  footerInColumn: {
    paddingHorizontal: theme.spacing[3],
  },
  footerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  footerText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
