import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useToast } from "@/contexts/toast-context";
import { KeyboardRoom, useKeyboardIsOver } from "@/keyboard/shift";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { useChatListState } from "@/needs-you/use-needs-you";
import { listPicksToTake } from "@/questions/take-picks";
import type { AnswersSendButton } from "@/questions/use-answers-send";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { afterTyping, AnswerTypingArea } from "../answer-typing";
import { useIdleWords } from "../away-line";
import { BOARD } from "../board-colors";
import { useBoardMessage } from "../board-send";
import type { BoardChatTarget } from "../chat-side";
import { useChatDetails } from "../chat-side-view";
import type { BoardGauge } from "../gauges";
import type { HeldChat } from "../held-view";
import { HoldKey, Key } from "../keycap";
import { nextChatKey } from "../model";
import {
  focusBoardChat,
  releaseBoardChat,
  setBigStreet,
  setBoardView,
  showRound,
  useBoardPlace,
  type BoardView,
} from "../place-store";
import type { ReadyChat } from "../ready";
import { useReadyActions } from "../ready-view";
import type { BoardReply } from "../reply-store";
import { useSceneStore, type SceneTap } from "../scene/scene-store";
import type { StreetSource } from "../scene/street-feed";
import { findTapped } from "../scene/street-model";
import { useStreetOn } from "../scene/street-on";
import { KEYBOARD_FROM, StreetFeed } from "../scene/street-stack";
import type { BoardScriptJob } from "../script-jobs";
import { useStepBack } from "../step-back";
import { takePicks } from "../take-picks";
import type { TodoRunFocus } from "../todo-block";
import type { BoardTodo } from "../todos";
import { AnswerDock, useDockView } from "./answer-dock";
import { ChatBody, ChatHead } from "./chat-panel";
import { HeadClock, WideHead } from "./head";
import { hasStreetRoom, isNarrowWindow, listWidth, WIDE_GAP, type StreetState } from "./layout";
import { LimitsPanel } from "./limits";
import { openChatOnBoard } from "../open";
import { ListPanel, type BoardLists } from "./list-panel";
import { listChatAsks, shopChatKey, tabOfChat } from "./model";
import { StreetBand } from "./street-band";

// The wide board (docs/control-board.md, "The wide board"): an iPad either way up and a Mac window.
// The chats on the left; the street, the chat he picked and its answer box on the right.

export interface WideBoardProps {
  window: { width: number; height: number };
  view: BoardView;
  lists: BoardLists;
  answerFor: AnswerFor;
  hostLabels: ReadonlyMap<string, string>;
  /** The waiting chat on the right; null while it shows one that waits on nothing. */
  focus: NeedsYouChat | null;
  /** The chat on the right, for its conversation. */
  side: BoardChatTarget | null;
  held: HeldChat;
  todoRun: { todo: BoardTodo; label: string } | null;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  flashing: boolean;
  streetSource: StreetSource;
  /** The settings lie over the board. */
  covered: boolean;
  toSend: { answers: number; chats: number };
  leftReplies: readonly BoardReply[];
  sending: boolean;
  sendButton: AnswersSendButton;
  onBack: () => void;
  onSettings: () => void;
  onNewChat: () => void;
  onRun: (focus: TodoRunFocus) => void;
  /** The window y app toasts must clear; null when the street takes the top. */
  onHeadBottom: (bottom: number | null) => void;
  /** A list, a project, a log or the pad in the chat's place; null for the chat. */
  children: ReactNode;
}

function openReview(): void {
  afterTyping(() => setBoardView({ kind: "review" }));
}

function openScriptLog(key: string): void {
  afterTyping(() => setBoardView({ kind: "script", key }));
}

/** Goes to a chat of any list, with its list on the left. */
function openBoardChat(key: string, lists: BoardLists): void {
  const tab = tabOfChat(key, lists);
  if (tab === "need") {
    focusBoardChat(key);
    return;
  }
  const ready = lists.ready.find((chat) => chat.key === key);
  const chat = ready ?? lists.working.find((entry) => entry.key === key);
  if (chat) openChatOnBoard(chat, ready?.replyAgentId ?? null, { tab });
}

/** A person opens their chat; a shop the chat in it that waits first. */
function useStreetTap(lists: BoardLists): (tap: SceneTap) => void {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(
    (tap) => {
      const tapped = findTapped(useSceneStore.getState().street, tap);
      if (!tapped) return;
      if (tapped.person) {
        openBoardChat(tapped.person.id, lists);
        return;
      }
      const key = shopChatKey(tapped.shop, {
        ask: lists.waiting,
        fail: lists.ready.filter((chat) => chat.kind === "failed"),
        done: lists.ready.filter((chat) => chat.kind === "finished"),
        work: lists.working,
      });
      if (key) openBoardChat(key, lists);
      else toast.show(t("board.wide.shopShut"));
    },
    [lists, t, toast],
  );
}

/** Marks it read and goes on: the next finished one, else a chat that waits, else the clock. */
function useMarkRead(lists: BoardLists, onNext: (() => void) | null): (chat: ReadyChat) => void {
  const actions = useReadyActions();
  return useCallback(
    (chat) =>
      afterTyping(() => {
        const { ready } = lists;
        actions.markRead(chat);
        const at = ready.findIndex((entry) => entry.key === chat.key);
        const next = ready[at + 1] ?? ready.find((entry) => entry.key !== chat.key);
        if (next) openChatOnBoard(next, next.replyAgentId, { tab: "finished" });
        else if (onNext) onNext();
        else releaseBoardChat();
      }),
    [actions, lists, onNext],
  );
}

/** How long the chat waits, works, or is done, for its head. */
function headTime(focus: NeedsYouChat | null, held: HeldChat, key: string, lists: BoardLists) {
  if (focus) {
    return focus.waitingSince === null
      ? null
      : ({ state: "waiting", since: focus.waitingSince } as const);
  }
  if (held.ready) {
    const { kind, since } = held.ready;
    return since === null ? null : { state: kind, since };
  }
  const since = lists.working.find((chat) => chat.key === key)?.runningSince ?? null;
  return since === null ? null : ({ state: "working", since } as const);
}

export function WideBoard(props: WideBoardProps): ReactElement {
  const { window, lists, answerFor, focus, side, view, children: page } = props;
  const { t } = useTranslation();
  const narrow = isNarrowWindow(window.width);
  const width = listWidth(window.width);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const toggleLimits = useCallback(() => setLimitsOpen((open) => !open), []);
  const closeLimits = useCallback(() => setLimitsOpen(false), []);
  const streetOn = useStreetOn();
  const street = streetOn && hasStreetRoom(window.height);
  const bigPicked = useBoardPlace((state) => state.bigStreet);
  const big = street && bigPicked;
  const chat = page ? null : (focus ?? side);
  const idle = !page && !chat;
  const streetKey = useMemo(
    () =>
      street ? { big: big || idle, onPress: () => afterTyping(() => setBigStreet(!big)) } : null,
    [big, idle, street],
  );

  // One way back: what lies on top goes first.
  const pageOpen = Boolean(page) && view.kind !== "markup";
  const running = props.todoRun !== null;
  const stepBack = useCallback(() => {
    if (limitsOpen) setLimitsOpen(false);
    else if (big) setBigStreet(false);
    else showRound();
  }, [big, limitsOpen]);
  useStepBack(!props.covered && (limitsOpen || big || pageOpen || running), stepBack);

  return (
    <>
      {streetOn ? <StreetFeed source={props.streetSource} /> : null}
      <View style={styles.row}>
        <View style={inlineUnistylesStyle({ width })}>
          <ListPanel
            lists={lists}
            answerFor={answerFor}
            hostLabels={props.hostLabels}
            selectedKey={chat?.key ?? null}
            flashing={props.flashing}
            gauges={props.gauges}
            jobs={props.jobs}
            limitsOpen={limitsOpen}
            onLimits={toggleLimits}
            street={streetKey}
            toSend={props.toSend}
            leftReplies={props.leftReplies}
            sending={props.sending}
            onBack={props.onBack}
            onSettings={props.onSettings}
            onNewChat={props.onNewChat}
            onReview={openReview}
            onScript={openScriptLog}
            sendButton={props.sendButton}
          />
        </View>
        <ShownPanel {...props} street={street} big={big} idle={idle} narrow={narrow} />
      </View>
      {limitsOpen ? (
        <>
          <PressHighlight
            onPress={closeLimits}
            accessibilityRole="button"
            accessibilityLabel={t("board.close")}
            style={styles.scrim}
            testID="board-limits-scrim"
          />
          <View style={[styles.limits, inlineUnistylesStyle({ width })]}>
            <LimitsPanel gauges={props.gauges} />
          </View>
        </>
      ) : null}
    </>
  );
}

/** The chat on the right: what it asks, what its box shows, and where Next chat goes. */
function useShownChat({
  lists,
  answerFor,
  focus,
  side,
  held,
  todoRun,
  children: page,
  big,
}: WideBoardProps & { big: boolean }) {
  const chat = page ? null : (focus ?? side);
  const chatKey = chat?.key ?? "";
  const nextKey = useMemo(
    () => nextChatKey(lists.waiting, chatKey || null, answerFor),
    [answerFor, chatKey, lists.waiting],
  );
  const onNext = useMemo(
    () => (nextKey ? () => afterTyping(() => focusBoardChat(nextKey)) : null),
    [nextKey],
  );
  const asks = useMemo(
    () => listChatAsks({ chatKey, waiting: focus, todos: lists.todos, answerFor }),
    [answerFor, chatKey, focus, lists.todos],
  );
  const dock = useDockView(chat ? chatKey : null, asks);
  const details = useChatDetails(chat, chatKey, big);
  // The box has the key itself where going on is what is left to do in this chat.
  const isDone = dock.shown === "answers" || (dock.shown === null && !focus && !held.ready);
  const boxHasNext = todoRun === null && dock.mode === "ask" && isDone;
  return { chat, chatKey, onNext, asks, dock, details, boxHasNext };
}

type ShownChatState = ReturnType<typeof useShownChat>;

function resolveStreetState(input: { big: boolean; idle: boolean; typing: boolean }): StreetState {
  if (input.big || input.idle) return "big";
  return input.typing ? "typing" : "rest";
}

/** The right side: the street, then a chat with its answer box, or a page in its place. */
function ShownPanel({
  street,
  big,
  idle,
  narrow,
  ...props
}: WideBoardProps & {
  /** There is a street on this board. */
  street: boolean;
  big: boolean;
  idle: boolean;
  narrow: boolean;
}): ReactElement {
  const shown = useShownChat({ ...props, big });
  const typing = useKeyboardIsOver(KEYBOARD_FROM);
  const onTap = useStreetTap(props.lists);
  const streetState = resolveStreetState({ big, idle, typing });
  // Under the street the head is far below the toasts.
  const clearsToasts = !street || streetState === "typing";
  const head = (
    <PanelHead
      {...props}
      shown={shown}
      big={big}
      idle={idle}
      narrow={narrow}
      overStreet={street}
      windowWidth={props.window.width}
      onBottom={clearsToasts ? props.onHeadBottom : undefined}
    />
  );
  return (
    <View
      style={styles.panel}
      testID={shown.chat ? `board-chat-${shown.chat.workspaceId}` : "board-right"}
    >
      {street ? (
        <StreetBand state={streetState} covered={props.covered} onTap={onTap}>
          {head}
        </StreetBand>
      ) : (
        head
      )}
      {/* The chat stays under the big street, so it is there at once when he comes back. */}
      <View style={[styles.main, big || idle ? styles.gone : null]}>
        <AnswerTypingArea below={WIDE_GAP}>
          <PanelBody {...props} shown={shown} typing={typing} narrow={narrow} />
        </AnswerTypingArea>
      </View>
      <KeyboardRoom below={WIDE_GAP} />
    </View>
  );
}

function PanelHead({
  shown,
  big,
  idle,
  narrow,
  overStreet,
  windowWidth,
  onBottom,
  ...props
}: WideBoardProps &
  HeadPlace & {
    shown: ShownChatState;
    big: boolean;
    idle: boolean;
    narrow: boolean;
  }): ReactElement | null {
  const { lists, focus, held, hostLabels } = props;
  const { chat } = shown;
  const place = { overStreet, windowWidth, onBottom };
  if (idle) return <IdleHead {...place} lists={lists} />;
  if (big) return <BigStreetHead {...place} chatTitle={chat?.title ?? null} />;
  if (!chat) return <PageHead {...place} view={props.view} lists={lists} toSend={props.toSend} />;
  return (
    <ChatHead
      {...place}
      chat={chat}
      hostLabel={hostLabels.get(chat.serverId) ?? chat.serverId}
      time={headTime(focus, held, chat.key, lists)}
      details={shown.details}
      narrow={narrow}
      onNext={shown.boxHasNext ? null : shown.onNext}
    />
  );
}

function PanelBody({
  shown,
  typing,
  narrow,
  ...props
}: WideBoardProps & {
  shown: ShownChatState;
  typing: boolean;
  narrow: boolean;
}): ReactElement {
  const { lists, answerFor, side, todoRun, view, children: page } = props;
  const { chat, dock, onNext } = shown;
  const onMarkRead = useMarkRead(lists, onNext);
  const message = useBoardMessage();
  const onSay = useCallback(
    (text: string) => {
      if (side) void message(side, text);
    },
    [message, side],
  );
  if (page) {
    return (
      <>
        <View style={[styles.page, view.kind === "markup" ? styles.pagePad : null]}>{page}</View>
        {view.kind === "review" ? <TakeRest lists={lists} answerFor={answerFor} /> : null}
      </>
    );
  }
  return (
    <ChatBody target={side} details={shown.details} composes={dock.composes && !todoRun}>
      {chat ? (
        <AnswerDock
          chatKey={shown.chatKey}
          waiting={props.focus}
          held={props.held}
          asks={shown.asks}
          dock={dock}
          answerFor={answerFor}
          run={todoRun}
          typing={typing}
          narrow={narrow}
          onNext={onNext}
          toSend={props.toSend.answers}
          sending={props.sending}
          sendButton={props.sendButton}
          onRun={props.onRun}
          onRunClose={showRound}
          onSay={onSay}
          onMarkRead={onMarkRead}
        />
      ) : null}
    </ChatBody>
  );
}

interface HeadPlace {
  overStreet: boolean;
  windowWidth: number;
  onBottom?: (bottom: number | null) => void;
}

/** Nothing waits: the time, over the whole street. */
function IdleHead({ lists, ...place }: HeadPlace & { lists: BoardLists }): ReactElement {
  const { t } = useTranslation();
  const idle = useIdleWords("board.idle");
  const isKnown = useChatListState().whenEmpty === "nothingWaits";
  const { working, ready } = lists;
  const words = [
    ...(isKnown || working.length > 0 ? [t("board.workingCount", { count: working.length })] : []),
    ...(isKnown || ready.length > 0
      ? [t("board.wide.finishedUnread", { total: ready.length })]
      : []),
  ];
  return (
    <WideHead
      {...place}
      tall={place.overStreet}
      title={idle ?? t("board.title")}
      sub={words.join(" · ")}
      lead={CLOCK}
      testID="board-idle"
    />
  );
}

const CLOCK = <HeadClock />;

function BigStreetHead({
  chatTitle,
  ...place
}: HeadPlace & {
  /** Null while a page is under the street. */
  chatTitle: string | null;
}): ReactElement {
  const { t } = useTranslation();
  const handleBack = useCallback(() => setBigStreet(false), []);
  return (
    <WideHead {...place} tall title={t("board.wide.streetTitle")} sub={t("board.wide.streetHint")}>
      <Key
        label={chatTitle ? t("board.wide.backTo", { chat: chatTitle }) : t("board.back")}
        small
        onPress={handleBack}
        style={styles.backKey}
        testID="board-street-back"
      />
    </WideHead>
  );
}

const PAGE_TITLE = {
  review: "board.wide.yourAnswers",
  ready: "board.finished",
  project: "board.project",
  script: "board.scriptLog",
  markup: "markup.markUp",
} as const;

function PageHead({
  view,
  lists,
  toSend,
  ...place
}: HeadPlace & {
  view: BoardView;
  lists: BoardLists;
  toSend: { answers: number; chats: number };
}): ReactElement {
  const { t } = useTranslation();
  const kind = view.kind === "round" || view.kind === "todo" ? "review" : view.kind;
  let sub = "";
  if (kind === "review") {
    sub = t("board.wide.answersFor", {
      answers: t("board.answersCount", { count: toSend.answers }),
      chats: t("board.wide.chatsCount", { count: toSend.chats }),
    });
  } else if (kind === "ready") sub = String(lists.ready.length);
  else if (view.kind === "markup") sub = view.pad.title;
  return (
    <WideHead {...place} title={t(PAGE_TITLE[kind])} sub={sub}>
      <Key label={t("board.close")} small onPress={showRound} testID="board-view-close" />
    </WideHead>
  );
}

/** Under his answers: the agent's pick for everything he left open, in every chat. */
function TakeRest({
  lists,
  answerFor,
}: {
  lists: BoardLists;
  answerFor: AnswerFor;
}): ReactElement | null {
  const { t } = useTranslation();
  const picks = useMemo(
    () => listPicksToTake(lists.waiting, answerFor),
    [answerFor, lists.waiting],
  );
  const handleConfirm = useCallback(() => takePicks(picks), [picks]);
  if (picks.length === 0) return null;
  return (
    <View style={styles.pageFoot}>
      <HoldKey
        label={t("board.wide.takeRest", { total: picks.length })}
        hint={t("board.hold")}
        onConfirm={handleConfirm}
        testID="board-all-picks-all-chats"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
    gap: WIDE_GAP,
  },
  panel: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: BOARD.panelBorder,
    backgroundColor: "#141519",
    boxShadow: BOARD.panelShadow,
    overflow: "hidden",
  },
  main: {
    flex: 1,
    minHeight: 0,
  },
  gone: {
    display: "none",
  },
  page: {
    flex: 1,
    minHeight: 0,
    paddingTop: 14,
    paddingHorizontal: 16,
  },
  pagePad: {
    paddingTop: 0,
    paddingHorizontal: 0,
  },
  pageFoot: {
    flexDirection: "row",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderTopWidth: 1,
    borderTopColor: "#101013",
  },
  backKey: {
    maxWidth: 280,
  },
  scrim: {
    ...StyleSheet.absoluteFill,
  },
  limits: {
    position: "absolute",
    top: 74,
    left: WIDE_GAP,
  },
});
