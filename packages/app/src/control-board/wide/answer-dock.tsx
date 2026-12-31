import { useCallback, useMemo, type ReactElement, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import { permissionRequestTitle } from "@/agent-stream/permission-title";
import { PressHighlight } from "@/components/ui/press-highlight";
import { firstAndMore } from "@/needs-you/command-steps";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { takePickBack } from "@/questions/answer-store";
import { listPicksToTake } from "@/questions/take-picks";
import type { AnswersSendButton } from "@/questions/use-answers-send";
import { afterTyping } from "../answer-typing";
import { BOARD } from "../board-colors";
import type { HeldChat } from "../held-view";
import { Key } from "../keycap";
import { ReadyPictureKey } from "../markup-pad";
import { findSendFailure } from "../model";
import { Lamp } from "../parts";
import { setDock, useBoardPlace } from "../place-store";
import { AnswerWords } from "../question-card";
import type { ReadyChat } from "../ready";
import { useLastReply } from "../ready-view";
import { SendFailureNote } from "../send-failure-note";
import { takePicks } from "../take-picks";
import type { TodoRunFocus } from "../todo-block";
import type { BoardTodo } from "../todos";
import { DockAsk, DockBox, DockRow, dockText, TextKey } from "./dock-frame";
import { PermissionDock } from "./dock-permission";
import { QuestionDock } from "./dock-question";
import { RunDock, TodoDock } from "./dock-todo";
import { nextAskKey, pickAsk, type WideAsk } from "./model";
import { boardText } from "../text-size";

// What the answer box shows of the chat on the right (docs/control-board.md, "The wide board").

type DockMode = "ask" | "message" | "read";

export interface DockView {
  mode: DockMode;
  /** The ask shown, his answers, or null: the chat is answered in its composer. */
  shown: WideAsk | "answers" | null;
  /** The chat's composer shows over the box. */
  composes: boolean;
}

/** The box of one chat: where he left it, else its first open ask. */
export function useDockView(chatKey: string | null, asks: readonly WideAsk[]): DockView {
  const place = useBoardPlace(({ dock }) => (dock?.chatKey === chatKey ? dock : null));
  return useMemo(() => {
    const shown = pickAsk(asks, place?.ask ?? null);
    const mode = shown === null ? "ask" : (place?.mode ?? "ask");
    return { mode, shown, composes: shown === null || mode === "message" };
  }, [asks, place]);
}

function askLabel(ask: WideAsk, t: TFunction): string {
  if (ask.kind === "question") return ask.entry.question.label ?? "?";
  if (ask.kind === "permission") return t("board.permissionShort");
  const commands = (ask.todo.row.todo.commands ?? []).map((command) => command.label);
  return commands.length > 0 ? commands.join(", ") : t("board.toDo");
}

function askTitle(ask: WideAsk, t: TFunction): string {
  if (ask.kind === "question") return stripMarkdownToText(ask.entry.question.title);
  if (ask.kind === "todo") return ask.todo.row.todo.text;
  return permissionRequestTitle(ask.permission.request) ?? t("board.permissionShort");
}

export interface AnswerDockProps {
  chatKey: string;
  /** Null when the chat waits on nothing. */
  waiting: NeedsYouChat | null;
  held: HeldChat;
  asks: readonly WideAsk[];
  dock: DockView;
  answerFor: AnswerFor;
  /** A command of this chat he started. */
  run: { todo: BoardTodo; label: string } | null;
  typing: boolean;
  narrow: boolean;
  /** Goes to the chat that needs him next; null when no other one does. */
  onNext: (() => void) | null;
  /** The answers the next SEND takes, from every chat. */
  toSend: number;
  sending: boolean;
  sendButton: AnswersSendButton;
  onRun: (focus: TodoRunFocus) => void;
  onRunClose: () => void;
  onSay: (text: string) => void;
  onMarkRead: (chat: ReadyChat) => void;
}

export function AnswerDock(props: AnswerDockProps): ReactElement | null {
  const { chatKey, waiting, asks, dock, run, typing, narrow } = props;
  const { t } = useTranslation();
  const { answerFor } = props;
  const picks = useMemo(
    () => (waiting ? listPicksToTake([waiting], answerFor) : []),
    [answerFor, waiting],
  );
  const { shown, mode } = dock;
  const shownKey = shown === null || shown === "answers" ? null : shown.key;
  const show = useCallback(
    (next: DockMode) => afterTyping(() => setDock({ chatKey, ask: shownKey, mode: next })),
    [chatKey, shownKey],
  );
  const showAsk = useCallback(() => show("ask"), [show]);
  const showMessage = useCallback(() => show("message"), [show]);
  const showChat = useCallback(() => show("read"), [show]);
  const handlePicks = useCallback(() => {
    takePicks(picks);
    // What is left after them: a question with no pick, or his answers.
    afterTyping(() => setDock(null));
  }, [picks]);
  if (run) {
    return (
      <DockBox typing={typing}>
        <>
          <Text style={dockText.lead} numberOfLines={1}>
            {t("board.toDoRun", { command: run.label })}
          </Text>
          <TextKey
            label={`‹ ${t("board.back")}`}
            onPress={props.onRunClose}
            testID="board-todo-run-close"
          />
        </>
        <RunDock todo={run.todo} label={run.label} onClose={props.onRunClose} />
      </DockBox>
    );
  }
  if (shown === null) return <CalmDock {...props} />;
  if (mode === "message") {
    return (
      <DockRow asks testID="board-dock-message">
        <Text style={styles.rowWords}>{t("board.wide.messageNote")}</Text>
        <TextKey
          label={`‹ ${t("board.wide.backToAsk")}`}
          onPress={showAsk}
          testID="board-dock-back"
        />
      </DockRow>
    );
  }
  if (mode === "read") {
    const answers = shown === "answers";
    return (
      <DockRow asks testID="board-dock-read">
        <Lamp on tone={answers ? "green" : "ask"} small />
        <Text style={styles.readTitle} numberOfLines={1}>
          {answers ? t("board.wide.answered") : askTitle(shown, t)}
        </Text>
        <Key
          label={t(answers ? "board.wide.show" : "board.wide.showAnswer")}
          small
          tone="lit"
          onPress={showAsk}
          testID="board-dock-answer"
        />
      </DockRow>
    );
  }

  return (
    <DockBox typing={typing}>
      <DockTop asks={asks} shown={shown} narrow={narrow} chatKey={chatKey}>
        {picks.length > 1 ? (
          <TextKey
            label={t("board.wide.takeAllPicks", { total: picks.length })}
            onPress={handlePicks}
            testID="board-all-picks"
          />
        ) : null}
        <TextKey label={t("board.wide.message")} onPress={showMessage} testID="board-dock-write" />
        <TextKey
          label={t("board.wide.readChat")}
          onPress={showChat}
          testID="board-dock-read-chat"
        />
      </DockTop>
      <ShownAsk {...props} shown={shown} />
    </DockBox>
  );
}

/** The ask itself, or his answers once every question has one. */
function ShownAsk({
  shown,
  ...props
}: AnswerDockProps & { shown: WideAsk | "answers" }): ReactElement {
  const { chatKey, waiting, asks, answerFor } = props;
  const failure = useBoardPlace((state) =>
    waiting ? findSendFailure(state.sendFailures, waiting) : null,
  );
  const note = useMemo(
    () =>
      failure ? (
        <SendFailureNote failure={failure} testID={`board-not-sent-${waiting?.workspaceId}`} />
      ) : null,
    [failure, waiting?.workspaceId],
  );
  const shownKey = shown === "answers" ? null : shown.key;
  const pin = useCallback(() => {
    if (shownKey) setDock({ chatKey, ask: shownKey, mode: "ask" });
  }, [chatKey, shownKey]);
  const goOn = useCallback(() => {
    if (shownKey) setDock({ chatKey, ask: nextAskKey(asks, shownKey), mode: "ask" });
  }, [asks, chatKey, shownKey]);
  if (shown === "answers") return <AnswersDock {...props} note={note} />;
  if (shown.kind === "question") {
    return (
      <QuestionDock
        key={shown.key}
        note={note}
        serverId={waiting?.serverId ?? ""}
        entry={shown.entry}
        answerFor={answerFor}
        onEnter={pin}
        onAnswered={goOn}
      />
    );
  }
  if (shown.kind === "permission") {
    return (
      <PermissionDock
        key={shown.key}
        serverId={waiting?.serverId ?? ""}
        permission={shown.permission}
      />
    );
  }
  return (
    <TodoDock
      key={shown.key}
      todo={shown.todo}
      waits={shown.open}
      onRun={props.onRun}
      onSay={props.onSay}
    />
  );
}

function DockTop({
  asks,
  shown,
  narrow,
  chatKey,
  children,
}: {
  asks: readonly WideAsk[];
  shown: WideAsk | "answers";
  narrow: boolean;
  chatKey: string;
  /** The small keys at its end. */
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  let lead: ReactElement;
  if (asks.length > 1) {
    lead = <AskChips asks={asks} shown={shown} narrow={narrow} chatKey={chatKey} />;
  } else {
    const [ask] = asks;
    let words = ask ? askLabel(ask, t) : "";
    if (ask?.kind === "permission") words = t("board.wide.asksForOk");
    if (ask?.kind === "todo") words = t("board.toDoRun", { command: words });
    if (ask?.kind === "todo" && !ask.todo.row.todo.commands?.length) words = t("board.toDo");
    lead = (
      <Text style={dockText.lead} numberOfLines={1}>
        {words}
      </Text>
    );
  }
  return (
    <>
      {lead}
      <View style={styles.links}>{children}</View>
    </>
  );
}

/** One chip per ask of the chat: the one shown has a border, an answered one a tick. */
function AskChips({
  asks,
  shown,
  narrow,
  chatKey,
}: {
  asks: readonly WideAsk[];
  shown: WideAsk | "answers" | null;
  narrow: boolean;
  chatKey: string;
}): ReactElement {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={[styles.chips, narrow ? styles.chipsNarrow : null]}
      contentContainerStyle={styles.chipsRow}
    >
      {asks.map((ask) => (
        <AskChip
          key={ask.key}
          ask={ask}
          chatKey={chatKey}
          current={shown !== null && shown !== "answers" && shown.key === ask.key}
        />
      ))}
    </ScrollView>
  );
}

function AskChip({
  ask,
  chatKey,
  current,
}: {
  ask: WideAsk;
  chatKey: string;
  current: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(
    () => afterTyping(() => setDock({ chatKey, ask: ask.key, mode: "ask" })),
    [ask.key, chatKey],
  );
  const label = askLabel(ask, t);
  const answered = ask.kind === "question" && !ask.open;
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="tab"
      aria-selected={current}
      accessibilityLabel={`${label}: ${askTitle(ask, t)}`}
      style={[styles.chip, current ? styles.chipCurrent : null]}
      highlightStyle={styles.chipPressed}
      testID={`board-ask-${label}`}
    >
      <Text style={[styles.chipText, answered ? styles.chipAnswered : null]} numberOfLines={1}>
        {answered ? `✓ ${label}` : label}
      </Text>
    </PressHighlight>
  );
}

/** Every question of the chat has an answer: what he said, and where to go from here. */
function AnswersDock({
  note,
  chatKey,
  waiting,
  asks,
  answerFor,
  onNext,
  toSend,
  sending,
  sendButton,
}: AnswerDockProps & { note: ReactNode }): ReactElement {
  const { t } = useTranslation();
  const questions = asks.filter((ask) => ask.kind === "question");
  const keys = onNext ? (
    <>
      <Key label={t("board.nextChat")} tone="lit" arrow onPress={onNext} testID="board-next-chat" />
      <Text style={styles.keysNote}>{t("board.wide.sendWhen")}</Text>
    </>
  ) : (
    <>
      <Key
        label={
          sending ? t("settings.notifications.sending") : t("needsYou.send", { count: toSend })
        }
        tone="lit"
        disabled={sending || toSend === 0}
        {...sendButton}
        accessibilityLabel={sending ? undefined : sendButton.accessibilityLabel}
        testID="board-dock-send"
      />
      <Text style={styles.keysNote}>{t("board.wide.lastOne")}</Text>
    </>
  );
  return (
    <DockAsk note={note} keys={keys} testID="board-dock-answers">
      <Text style={dockText.title} testID="board-all-answered">
        {questions.length === 1
          ? t("board.wide.answeredOne")
          : t("board.wide.answeredAll", { total: questions.length })}
      </Text>
      {questions.map((ask) => (
        <AnswerRow
          key={ask.key}
          chatKey={chatKey}
          ask={ask}
          serverId={waiting?.serverId ?? ""}
          answerFor={answerFor}
        />
      ))}
    </DockAsk>
  );
}

function AnswerRow({
  chatKey,
  ask,
  serverId,
  answerFor,
}: {
  chatKey: string;
  ask: Extract<WideAsk, { kind: "question" }>;
  serverId: string;
  answerFor: AnswerFor;
}): ReactElement {
  const { t } = useTranslation();
  const { agentId, question } = ask.entry;
  const answer = answerFor(serverId, agentId, question);
  const openQuestion = useCallback(
    () => setDock({ chatKey, ask: ask.key, mode: "ask" }),
    [ask.key, chatKey],
  );
  const handleChange = useCallback(() => {
    takePickBack({ serverId, agentId, question });
    openQuestion();
  }, [agentId, openQuestion, question, serverId]);
  return (
    <View style={styles.answer} testID={`board-question-${question.id}-answered`}>
      <Lamp on tone="green" small />
      <View style={styles.answerText}>
        <Text style={styles.answerTitle} numberOfLines={1}>
          {[question.label, stripMarkdownToText(question.title)].filter(Boolean).join("  ")}
        </Text>
        <AnswerWords question={question} answer={answer} lines={2} style={styles.answerWords} />
      </View>
      {answer?.pick ? (
        <TextKey
          label={t("questions.addWords")}
          onPress={openQuestion}
          testID={`board-question-${question.id}-add-words`}
        />
      ) : null}
      <TextKey
        label={t("board.change")}
        onPress={handleChange}
        testID={`board-question-${question.id}-change`}
      />
    </View>
  );
}

/** Under the composer of a chat that has no card to answer; nothing while it has no key to offer. */
function CalmDock({
  chatKey,
  waiting,
  held,
  asks,
  typing,
  narrow,
  onNext,
  onSay,
  onMarkRead,
}: AnswerDockProps): ReactElement | null {
  const { t } = useTranslation();
  // The keyboard covers it, as it covers what is under any composer.
  if (typing) return null;
  const chips =
    asks.length > 0 ? (
      <AskChips asks={asks} shown={null} narrow={narrow} chatKey={chatKey} />
    ) : null;
  if (waiting) {
    const commands = waiting.waitingCommandNames ?? waiting.waitingCommands;
    return (
      <DockRow asks testID="board-dock-prose">
        <Lamp on small />
        <Text style={styles.rowWords}>
          {commands.length > 0
            ? t("needsYou.commandsWaiting", { commands: firstAndMore(t, commands) })
            : t("board.answerInThisChat")}
        </Text>
        {chips}
      </DockRow>
    );
  }
  if (held.ready) {
    return (
      <ReadyDock chat={held.ready} onSay={onSay} onMarkRead={onMarkRead}>
        {chips}
      </ReadyDock>
    );
  }
  if (!onNext && !chips) return null;
  return (
    <DockRow asks={false} testID="board-dock-calm">
      {chips}
      {onNext ? (
        <Key
          label={t("board.nextChat")}
          tone="lit"
          small
          arrow
          onPress={onNext}
          testID="board-next-chat"
        />
      ) : null}
    </DockRow>
  );
}

function ReadyDock({
  chat,
  onSay,
  onMarkRead,
  children,
}: {
  chat: ReadyChat;
  onSay: (text: string) => void;
  onMarkRead: (chat: ReadyChat) => void;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const reply = useLastReply(chat);
  const failed = chat.kind === "failed";
  const handleMarkRead = useCallback(() => onMarkRead(chat), [chat, onMarkRead]);
  const handleTryAgain = useCallback(() => onSay(t("board.wide.tryAgain")), [onSay, t]);
  return (
    <DockRow asks={false} testID="board-dock-ready">
      {failed ? (
        <Text style={styles.error} testID={`board-ready-error-${chat.workspaceId}`}>
          {chat.error ?? t("board.failedNoReason")}
        </Text>
      ) : null}
      {failed && chat.replyAgentId ? (
        <Key
          label={t("board.wide.tryAgain")}
          tone="lit"
          small
          onPress={handleTryAgain}
          testID="board-try-again"
        />
      ) : null}
      <Key
        label={t("board.markRead")}
        tone={failed ? "plain" : "lit"}
        small
        onPress={handleMarkRead}
        testID="board-held-mark-read"
      />
      <ReadyPictureKey chat={chat} reply={reply.data ?? null} />
      {children}
    </DockRow>
  );
}

const styles = StyleSheet.create((theme) => ({
  links: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginLeft: "auto",
  },
  chips: {
    flexGrow: 0,
    flexShrink: 1,
    minWidth: 0,
  },
  chipsNarrow: {
    flexBasis: "100%",
  },
  chipsRow: {
    alignItems: "center",
    gap: 5,
    paddingVertical: 2,
  },
  chip: {
    minWidth: 48,
    maxWidth: 220,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 9,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: "#34343d",
    backgroundColor: "#141418",
  },
  chipCurrent: {
    borderColor: "#8b6cf0",
    backgroundColor: "#2d1f4a",
  },
  chipPressed: {
    backgroundColor: "#24242b",
  },
  chipText: {
    color: BOARD.text,
    fontSize: boardText(theme, 15),
    fontWeight: "700",
  },
  chipAnswered: {
    color: BOARD.green,
  },
  rowWords: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 200,
    minWidth: 200,
    color: "#c6c6cf",
    fontSize: boardText(theme, 14.5),
    lineHeight: boardText(theme, 20),
  },
  readTitle: {
    flex: 1,
    minWidth: 0,
    color: BOARD.text,
    fontSize: boardText(theme, 16),
    fontWeight: "600",
  },
  keysNote: {
    flexShrink: 1,
    color: BOARD.muted,
    fontSize: boardText(theme, 14),
  },
  answer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 5,
    paddingLeft: 12,
    paddingRight: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BOARD.answeredBorder,
    backgroundColor: BOARD.answeredFace,
  },
  answerText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  answerTitle: {
    color: BOARD.answeredTitle,
    fontSize: boardText(theme, 15),
    lineHeight: boardText(theme, 20),
    fontWeight: "600",
  },
  answerWords: {
    color: BOARD.greenText,
    fontSize: boardText(theme, 14.5),
    lineHeight: boardText(theme, 19),
  },
  error: {
    flexBasis: "100%",
    color: BOARD.red,
    fontSize: boardText(theme, 14.5),
    lineHeight: boardText(theme, 20),
  },
}));
