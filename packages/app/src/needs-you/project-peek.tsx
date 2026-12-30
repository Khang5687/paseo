import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { PermissionRequestCard } from "@/agent-stream/view";
import { Button } from "@/components/ui/button";
import { MenuTextField } from "@/components/ui/menu";
import type { SendPress } from "@/composer/send-to-chat";
import { goesOutText } from "@/hosts/goes-out-text";
import { useToast } from "@/contexts/toast-context";
import { answerParts } from "@/questions/answer-message";
import { answerKey } from "@/questions/answer-store";
import { useAnswersInMessageBox } from "@/questions/in-message-box";
import { questionHeading } from "@/questions/question-card";
import { sendQuestionAnswers } from "@/questions/send-answers";
import { useAnswersSend } from "@/questions/use-answers-send";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { recordTap } from "@/usage-store/taps";
import { firstAndMore } from "./command-steps";
import { chatLabel, openChatInput, type NeedsYouChat } from "./model";
import { openNeedsYou } from "./open";
import { useNeedsYouChats } from "./use-needs-you";

/** One host's copy of a sidebar project. */
export interface PeekProjectHost {
  serverId: string;
  projectId: string;
}

interface PeekQuestionTarget {
  chat: NeedsYouChat;
  agentId: string;
  question: AgentOpenQuestion;
}

/** The waiting chats of one project, oldest first. Mount it only while the peek is open. */
function useProjectWaitingChats(hosts: readonly PeekProjectHost[]): NeedsYouChat[] {
  const chats = useNeedsYouChats();
  return useMemo(
    () =>
      chats.filter((chat) =>
        hosts.some((host) => host.serverId === chat.serverId && host.projectId === chat.projectId),
      ),
    [chats, hosts],
  );
}

/** The first one whose answer does not stand in the chat's message box (`inMessageBox`). */
function firstQuestion(
  chat: NeedsYouChat,
  inMessageBox: ReadonlySet<string>,
): PeekQuestionTarget | null {
  for (const { agentId, questions } of chat.questionGroups) {
    const question = questions.find(
      ({ id }) => !inMessageBox.has(answerKey(chat.serverId, agentId, id)),
    );
    if (question) return { chat, agentId, question };
  }
  return null;
}

/**
 * Peek (owner decision Q94): the oldest waiting chat of a project with its first question, to
 * answer from the rail or the chip without leaving the open chat. One tap on the pick sends it;
 * the field sends your own words. A permission box shows its own buttons.
 *
 * Sending stops the chat waiting, which would take the peek away mid-send. From the first send
 * until it unmounts the peek keeps the chat it is answering and tells its owner, through
 * `onHoldChange`, to keep it shown, so "Sent" stays readable.
 */
export function ProjectPeek({
  hosts,
  onHoldChange,
  testID,
}: {
  hosts: readonly PeekProjectHost[];
  onHoldChange?: (held: boolean) => void;
  testID: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const chats = useProjectWaitingChats(hosts);
  const inMessageBox = useAnswersInMessageBox();
  const [sentText, setSentText] = useState<string | null>(null);
  const [heldChat, setHeldChat] = useState<NeedsYouChat | null>(null);
  const chat = heldChat ?? chats[0];
  const more = chats.filter((entry) => entry.workspaceId !== chat?.workspaceId).length;
  const handleSending = useCallback(() => setHeldChat(chat ?? null), [chat]);
  const handleOpen = useCallback(() => {
    if (chat) navigateToWorkspace(openChatInput(chat));
  }, [chat]);
  const held = heldChat !== null;
  useEffect(() => {
    if (!held || !onHoldChange) return;
    onHoldChange(true);
    return () => onHoldChange(false);
  }, [held, onHoldChange]);

  if (sentText !== null) {
    return (
      <View style={styles.container} testID={testID}>
        <Text style={styles.sent} testID={`${testID}-sent`}>
          {sentText}
        </Text>
      </View>
    );
  }
  if (!chat) return null;
  const target = firstQuestion(chat, inMessageBox);
  return (
    <View style={styles.container} testID={testID}>
      <Text style={styles.heading} numberOfLines={1}>
        {chatLabel(chat, " · ")}
      </Text>
      <PeekBody
        chat={chat}
        target={target}
        onSending={handleSending}
        onSent={setSentText}
        testID={testID}
      />
      <View style={styles.footer}>
        {more > 0 ? (
          <Button variant="ghost" size="sm" onPress={openNeedsYou} testID={`${testID}-more`}>
            {t("needsYou.peek.more", { count: more })}
          </Button>
        ) : (
          <View />
        )}
        <Button variant="ghost" size="sm" onPress={handleOpen} testID={`${testID}-open`}>
          {t("needsYou.peek.openChat")}
        </Button>
      </View>
    </View>
  );
}

function PeekBody({
  chat,
  target,
  onSending,
  onSent,
  testID,
}: {
  chat: NeedsYouChat;
  target: PeekQuestionTarget | null;
  onSending: () => void;
  onSent: (text: string) => void;
  testID: string;
}): ReactElement {
  const { t } = useTranslation();
  const permission = chat.permissions[0];
  if (target) {
    return (
      <PeekQuestion
        key={target.question.id}
        target={target}
        onSending={onSending}
        onSent={onSent}
        testID={testID}
      />
    );
  }
  if (permission) return <PermissionRequestCard permission={permission} serverId={chat.serverId} />;
  if (chat.waitingCommandNames) {
    return (
      <Text style={styles.meta}>
        {t("needsYou.commandsWaiting", { commands: firstAndMore(t, chat.waitingCommandNames) })}
      </Text>
    );
  }
  return <Text style={styles.meta}>{t("needsYou.answerInChat")}</Text>;
}

function PeekQuestion({
  target,
  onSending,
  onSent,
  testID,
}: {
  target: PeekQuestionTarget;
  onSending: () => void;
  onSent: (text: string) => void;
  testID: string;
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const { chat, agentId, question } = target;
  const typedRef = useRef("");
  const [typed, setTyped] = useState(false);
  const [sending, setSending] = useState(false);
  const heading = questionHeading(question);
  const pickText = question.pick ? stripMarkdownToText(question.pick).trim() : null;

  const send = useCallback(
    (answer: Omit<AgentQuestionAnswer, "updatedAt">, press: SendPress) => {
      recordTap("needs_you_answer");
      setSending(true);
      onSending();
      const full: AgentQuestionAnswer = { ...answer, updatedAt: Date.now() };
      void sendQuestionAnswers({
        serverId: chat.serverId,
        agentId,
        questions: [question],
        answerFor: () => full,
        press,
      })
        .then((outcome) => {
          if (outcome === "sent" || outcome === "queued") {
            const shown = answerParts(question, answer, t);
            const lines = [shown.answer, shown.added].filter(Boolean).join("\n");
            onSent(t(`needsYou.peek.${outcome}`, { answer: lines }));
          }
          if (outcome === "waiting") onSent(goesOutText(t, chat.serverId));
          return outcome;
        })
        .catch(() => toast.error(t("needsYou.sendFailed", { title: chat.title })))
        .finally(() => setSending(false));
    },
    [agentId, chat.serverId, chat.title, onSending, onSent, question, t, toast],
  );
  const chats = useMemo(() => [{ serverId: chat.serverId, agentId }], [agentId, chat.serverId]);
  const pickButton = useAnswersSend({
    chats,
    label: `${t("questions.myPick")} ${pickText}`,
    onSend: useCallback(
      (press: SendPress) => send({ pick: true, text: typedRef.current.trim(), files: [] }, press),
      [send],
    ),
  });
  const handleChangeText = useCallback((text: string) => {
    typedRef.current = text;
    setTyped(text.trim().length > 0);
  }, []);
  const sendText = useCallback(
    (press: SendPress) => {
      const text = typedRef.current.trim();
      if (text) send({ pick: false, text, files: [] }, press);
    },
    [send],
  );
  const handleEnter = useCallback(() => sendText("tap"), [sendText]);
  const sendButton = useAnswersSend({ chats, label: t("needsYou.peek.send"), onSend: sendText });

  return (
    <View style={styles.question}>
      <Text style={styles.title}>{heading}</Text>
      {question.body ? (
        <Text style={styles.body} numberOfLines={6}>
          {stripMarkdownToText(question.body)}
        </Text>
      ) : null}
      {pickText ? (
        <Button
          variant="secondary"
          size="sm"
          disabled={sending}
          {...pickButton}
          testID={`${testID}-pick`}
        >
          {`➡️ ${t("questions.myPick")} ${pickText}`}
        </Button>
      ) : null}
      <View style={styles.ownRow}>
        <View style={styles.ownField}>
          <MenuTextField
            onChangeText={handleChangeText}
            onSubmitEditing={handleEnter}
            placeholder={t("questions.ownPlaceholder")}
            editable={!sending}
            testID={`${testID}-text`}
          />
        </View>
        <Button
          variant="default"
          size="sm"
          disabled={!typed}
          loading={sending}
          {...sendButton}
          testID={`${testID}-send`}
        >
          {t("needsYou.peek.send")}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    width: "100%",
    maxWidth: 360,
  },
  heading: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  question: {
    gap: theme.spacing[2],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  body: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  ownRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  ownField: {
    flex: 1,
    minWidth: 0,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  sent: {
    color: theme.colors.statusSuccess,
    fontSize: theme.fontSize.base,
  },
}));
