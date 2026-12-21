import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { TFunction } from "i18next";
import { useIsFocused } from "expo-router/react-navigation";
import { router, type Href } from "expo-router";
import { ScopedTheme, StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PermissionRequestCard } from "@/agent-stream/view";
import { useRegisterAppShellToastChrome } from "@/components/toast-host";
import { PressHighlight } from "@/components/ui/press-highlight";
import {
  compactHeaderInnerHeight,
  HEADER_INNER_HEIGHT,
  HEADER_TOP_PADDING_MOBILE,
  useIsCompactFormFactor,
} from "@/constants/layout";
import { useAppSettings } from "@/hooks/use-settings";
import { chatLabel, type AnswerFor, type NeedsYouChat } from "@/needs-you/model";
import { useAnswerFor, useSendEveryChat } from "@/needs-you/send-every-chat";
import { useNeedsYouChats, useOwnerTodos } from "@/needs-you/use-needs-you";
import { isQuestionAnswered } from "@/questions/answer-message";
import { saveQuestionAnswer } from "@/questions/answer-store";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHosts } from "@/runtime/host-runtime";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import {
  navigateToWorkspace,
  useLastWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { buildHostRootRoute, buildNewWorkspaceRoute } from "@/utils/host-routes";
import { AlertEdge, useBoardAlert, WashLayer } from "./alert-view";
import { BOARD } from "./board-colors";
import { releaseBoardAudio, setBoardFeedbackSettings } from "./feedback";
import { SegmentGauge, useBoardGauges } from "./gauge";
import type { BoardGauge } from "./gauges";
import { HoldKey, Key } from "./keycap";
import {
  buildBoardQueue,
  countReadyToSend,
  formatElapsed,
  hideSentQuestions,
  listBoardQuestions,
  listPicksToTake,
  listWorkingChats,
  nextChatKey,
  type PickToTake,
  type WorkingChat,
} from "./model";
import { Annunciator, Engraved, HostChip, Lamp, Panel, Readout } from "./parts";
import { BoardQuestionCard } from "./question-card";
import { ScriptJobReadout, useRunningScriptJobs, type BoardScriptJob } from "./script-jobs";
import { BoardSettingsPanel } from "./settings-panel";
import { TodoBlock, TodoRunView, type TodoRunFocus } from "./todo-block";
import { buildBoardTodos, type BoardTodo } from "./todos";
import { useBoardKeepAwake, useNow } from "./use-now";

// The control board (docs/control-board.md): a full-screen cockpit for the iPad and the phone.
// The big area answers one waiting chat at a time; the rail shows what else waits and what runs;
// one SEND answers every chat. It reads and writes what Needs you does.

type BoardMode = "wide" | "tall" | "phone";

const NO_SENT: ReadonlySet<string> = new Set();

export function BoardScreen(): ReactElement | null {
  // Stack screens stay mounted under the next one; the board's timers, keep-awake and session
  // reads stop while it is hidden.
  const isFocused = useIsFocused();
  return isFocused ? <BoardContent /> : null;
}

function useHostLabels(): ReadonlyMap<string, string> {
  const hosts = useHosts();
  return useMemo(() => new Map(hosts.map((host) => [host.serverId, host.label])), [hosts]);
}

function useWorkingChats(): WorkingChat[] {
  const sessions = useSessionStore((state) => state.sessions);
  return useMemo(() => listWorkingChats(sessions), [sessions]);
}

function resolveBoardMode(isCompact: boolean, width: number, height: number): BoardMode {
  if (isCompact) return "phone";
  return height > width ? "tall" : "wide";
}

function todoBlockStyle(mode: BoardMode): StyleProp<ViewStyle> {
  if (mode === "wide") return styles.railBlockWide;
  if (mode === "tall") return styles.todosTall;
  return null;
}

function railBlockStyle(mode: BoardMode): StyleProp<ViewStyle> {
  if (mode === "wide") return styles.railBlockWide;
  if (mode === "tall") return styles.railBlockTall;
  return null;
}

/** Lists the hosts whose chats take to-do run reports, as one string so a store change of anything
 *  else does not re-render the board. */
function selectHostsRunningTodoCommands(state: ReturnType<typeof useSessionStore.getState>) {
  return Object.entries(state.sessions)
    .filter(([, session]) => hostSupportsFeature(session?.serverInfo, "ownerTodoCommands"))
    .map(([serverId]) => serverId)
    .join("\n");
}

/**
 * Keeps app toasts clear of the wait timer and SEND (docs/control-board.md). Toasts sit at the top
 * of the screen; with a chat in the big area they drop to just under its head, where the timer
 * is. SEND sits at the bottom, out of their way on every layout.
 */
function useBoardToastClearance(headBottom: number | null, insetTop: number): void {
  const isCompact = useIsCompactFormFactor();
  const { fontScale } = useViewportSnapshot();
  const toastTop =
    insetTop +
    (isCompact
      ? HEADER_TOP_PADDING_MOBILE + compactHeaderInnerHeight(fontScale)
      : HEADER_INNER_HEIGHT);
  const chrome = useMemo(
    () => ({
      topExtra: headBottom === null ? 0 : Math.max(1, Math.ceil(headBottom - toastTop)),
      left: 0,
      right: 0,
    }),
    [headBottom, toastTop],
  );
  useRegisterAppShellToastChrome(headBottom !== null, chrome);
}

function BoardContent(): ReactElement {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const boardSettings = settings.controlBoard;
  useBoardKeepAwake(settings.startInBoard);
  useEffect(() => setBoardFeedbackSettings(boardSettings), [boardSettings]);
  useEffect(() => releaseBoardAudio, []);
  const viewport = useViewportSnapshot();
  const isCompact = useIsCompactFormFactor();
  const mode = resolveBoardMode(isCompact, viewport.width, viewport.height);
  const insets = viewport.safeArea;

  const waiting = useNeedsYouChats();
  const { alert, flashing, onTouch } = useBoardAlert(waiting, boardSettings.settleMs);
  const [sent, setSent] = useState<ReadonlySet<string>>(NO_SENT);
  // A sent question leaves the set once the host closes it, so the set never grows.
  useEffect(() => {
    if (sent.size === 0) return;
    const open = new Set(waiting.flatMap((chat) => listBoardQuestions(chat).map((q) => q.key)));
    const stillOpen = [...sent].filter((key) => open.has(key));
    if (stillOpen.length !== sent.size) setSent(new Set(stillOpen));
  }, [sent, waiting]);
  const chats = useMemo(() => hideSentQuestions(waiting, sent), [sent, waiting]);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const queue = useMemo(() => buildBoardQueue(chats, focusKey), [chats, focusKey]);
  const answerFor = useAnswerFor();
  const ready = useMemo(() => countReadyToSend(chats, answerFor), [answerFor, chats]);
  const { sending, send } = useSendEveryChat(answerFor);
  const working = useWorkingChats();
  const hostLabels = useHostLabels();
  const hosts = useHosts();
  const lastSelection = useLastWorkspaceSelection();
  const { gauges, readers: gaugeReaders } = useBoardGauges(mode === "phone" ? 2 : 4);
  const { jobs, readers: jobReaders } = useRunningScriptJobs();

  const ownerTodos = useOwnerTodos();
  const runningHostsKey = useSessionStore(selectHostsRunningTodoCommands);
  const todos = useMemo(() => {
    const runningHosts = new Set(runningHostsKey.split("\n"));
    return buildBoardTodos(ownerTodos, (serverId) => runningHosts.has(serverId));
  }, [ownerTodos, runningHostsKey]);
  const [todoFocus, setTodoFocus] = useState<TodoRunFocus | null>(null);
  const focusedTodo = todoFocus
    ? (todos.find(
        (todo) =>
          todo.row.key === todoFocus.key &&
          todo.commands.some((entry) => entry.command.label === todoFocus.label),
      ) ?? null)
    : null;
  // A to-do a clean run ticked off leaves the list: the big area goes back to the round.
  useEffect(() => {
    if (todoFocus && !focusedTodo) setTodoFocus(null);
  }, [focusedTodo, todoFocus]);
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollY.current = event.nativeEvent.contentOffset.y;
  }, []);
  const handleRunTodo = useCallback((focus: TodoRunFocus) => {
    setTodoFocus(focus);
    // On the phone the big area is at the top of the scroll.
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, []);
  const handleCloseTodo = useCallback(() => setTodoFocus(null), []);
  const todoRun = useMemo(
    () => (focusedTodo && todoFocus ? { todo: focusedTodo, label: todoFocus.label } : null),
    [focusedTodo, todoFocus],
  );

  const [headBottom, setHeadBottom] = useState<number | null>(null);
  // Measured in the window: add the scroll, so the toast clears the head where it sits unscrolled.
  const handleHeadBottom = useCallback(
    (bottom: number | null) => setHeadBottom(bottom === null ? null : bottom + scrollY.current),
    [],
  );
  useBoardToastClearance(headBottom, insets.top);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const handleNewChat = useCallback(() => router.push(buildNewWorkspaceRoute()), []);
  // A touch anywhere ends the alert; the board never claims the touch.
  const handleTouchCapture = useCallback(() => {
    onTouch();
    return false;
  }, [onTouch]);

  const sendAndHide = useCallback(async () => {
    const result = await send(chats);
    if (result.sentQuestions.length === 0) return;
    setSent((current) => new Set([...current, ...result.sentQuestions]));
  }, [chats, send]);
  const handleSend = useCallback(() => void sendAndHide(), [sendAndHide]);
  const handleNextChat = useCallback(
    () => setFocusKey(nextChatKey(chats, queue.focus?.key ?? null)),
    [chats, queue.focus?.key],
  );
  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // Opened straight from startup: go where the app would have opened.
    const serverId = lastSelection?.serverId ?? hosts[0]?.serverId;
    if (serverId) router.replace(buildHostRootRoute(serverId) as Href);
  }, [hosts, lastSelection?.serverId]);

  const phone = mode === "phone";
  const big = (
    <BigArea
      mode={mode}
      chats={chats}
      focus={queue.focus}
      otherCount={queue.nextUp.length}
      answerFor={answerFor}
      hostLabels={hostLabels}
      onNextChat={handleNextChat}
      onHeadBottom={handleHeadBottom}
      gauges={gauges}
      jobs={jobs}
      todoRun={todoRun}
      onCloseTodo={handleCloseTodo}
    />
  );
  const counts = (
    <CountsPanel needYou={chats.length} working={working.length} flashing={flashing} />
  );
  const todoBlock = (
    <TodoBlock
      todos={todos}
      hostLabels={hostLabels}
      onRun={handleRunTodo}
      scrolls={!phone}
      style={todoBlockStyle(mode)}
    />
  );
  const nextUp = (
    <NextUpBlock
      chats={queue.nextUp}
      answerFor={answerFor}
      hostLabels={hostLabels}
      onFocus={setFocusKey}
      style={railBlockStyle(mode)}
      scrolls={!phone}
    />
  );
  const running = (
    <RunningBlock
      chats={working}
      hostLabels={hostLabels}
      style={railBlockStyle(mode)}
      scrolls={!phone}
    />
  );
  const sendKey = (
    <SendKey
      answers={ready.answers}
      chats={ready.chats}
      sending={sending}
      onPress={handleSend}
      style={phone ? styles.sendPhone : null}
    />
  );
  const newChatKey = (
    <Key label={t("board.newChat")} onPress={handleNewChat} testID="board-new-chat" />
  );
  const settingsKey = (
    <Key
      label={t("board.settings")}
      small
      tone="dark"
      onPress={openSettings}
      testID="board-settings-key"
    />
  );
  const gaugeViews = gauges.map((gauge) => <SegmentGauge key={gauge.key} gauge={gauge} />);
  const overlays = (
    <>
      {gaugeReaders}
      {jobReaders}
      {alert.phase === "edge" ? <AlertEdge phone={phone} /> : null}
      {settingsOpen ? (
        <BoardSettingsPanel phone={phone} bottomInset={insets.bottom} onClose={closeSettings} />
      ) : null}
    </>
  );
  const washing = alert.phase === "wash";
  // Idle, the big area shows the limits and the script sized up under the clock, so the strip
  // leaves them out.
  const bigIdle = !todoRun && !queue.focus;

  if (phone) {
    const hasStrip = !bigIdle && (gauges.length > 0 || jobs.length > 0);
    return (
      <View
        style={styles.root}
        testID="board-screen"
        onStartShouldSetResponderCapture={handleTouchCapture}
      >
        <WashLayer on={washing} />
        <View style={[styles.topBar, { paddingTop: 6 + insets.top }]}>
          <WashLayer on={washing} testID={null} />
          <Key label={t("board.back")} small onPress={handleBack} testID="board-back" />
          <Text style={styles.topTitle}>{t("board.title")}</Text>
          {settingsKey}
          <ClockReadout style={styles.topClock} />
        </View>
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={[styles.phoneContent, { paddingBottom: 96 + insets.bottom }]}
          keyboardShouldPersistTaps="handled"
          onScroll={handleScroll}
          scrollEventThrottle={32}
        >
          {big}
          {counts}
          {hasStrip ? (
            <Panel style={styles.stripPhone} testID="board-strip">
              {gaugeViews}
              <ScriptJobReadout jobs={jobs} />
            </Panel>
          ) : null}
          {todoBlock}
          {nextUp}
          {running}
        </ScrollView>
        <Panel style={[styles.bottomBar, { paddingBottom: 8 + insets.bottom }]}>
          {newChatKey}
          {sendKey}
        </Panel>
        {overlays}
      </View>
    );
  }

  const padding = {
    paddingTop: 12 + insets.top,
    paddingBottom: 10 + insets.bottom,
    paddingLeft: 14 + insets.left,
    paddingRight: 14 + insets.right,
  };
  const strip = (
    <BoardStrip
      tall={mode === "tall"}
      gauges={bigIdle ? NO_GAUGES : gauges}
      jobs={bigIdle ? NO_JOBS : jobs}
      onBack={handleBack}
    >
      {settingsKey}
      {newChatKey}
      {sendKey}
    </BoardStrip>
  );

  if (mode === "tall") {
    return (
      <View
        style={[styles.root, styles.boardGap, padding]}
        testID="board-screen"
        onStartShouldSetResponderCapture={handleTouchCapture}
      >
        <WashLayer on={washing} />
        <View style={styles.flex}>{big}</View>
        {counts}
        {todoBlock}
        <View style={styles.tallRail}>
          {nextUp}
          {running}
        </View>
        {strip}
        {overlays}
      </View>
    );
  }

  return (
    <View
      style={[styles.root, styles.boardGap, padding]}
      testID="board-screen"
      onStartShouldSetResponderCapture={handleTouchCapture}
    >
      <WashLayer on={washing} />
      <View style={styles.wideRow}>
        <View style={styles.wideMain}>{big}</View>
        <View style={styles.wideRail}>
          {counts}
          {todoBlock}
          {nextUp}
          {running}
        </View>
      </View>
      {strip}
      {overlays}
    </View>
  );
}

const NO_GAUGES: readonly BoardGauge[] = [];
const NO_JOBS: readonly BoardScriptJob[] = [];

/**
 * The tablet strip. Wide: one row. Tall has no room for that: the keys (children) share Back's
 * row and the gauges and script take a row under it.
 */
function BoardStrip({
  tall,
  gauges,
  jobs,
  onBack,
  children,
}: {
  tall: boolean;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  onBack: () => void;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const hasInfo = gauges.length > 0 || jobs.length > 0;
  // The gauges two by two, then the running script, which shrinks to the room left.
  const info = hasInfo ? (
    <View style={[styles.stripInfo, tall ? null : styles.flex]}>
      {gauges.length > 0 ? (
        <View style={styles.stripGauges}>
          {gauges.map((gauge) => (
            <SegmentGauge key={gauge.key} gauge={gauge} />
          ))}
        </View>
      ) : null}
      <ScriptJobReadout jobs={jobs} />
    </View>
  ) : null;
  const head = (
    <>
      <Key label={t("board.back")} onPress={onBack} testID="board-back" />
      <View style={styles.stripTitle}>
        <Engraved>{t("board.title")}</Engraved>
        <ClockReadout />
      </View>
    </>
  );
  const keys = <View style={styles.stripKeys}>{children}</View>;
  if (tall) {
    return (
      <Panel style={[styles.strip, styles.stripTall]} testID="board-strip">
        <View style={styles.stripRow}>
          {head}
          <View style={styles.flex} />
          {keys}
        </View>
        {info}
      </Panel>
    );
  }
  return (
    <Panel style={styles.strip} testID="board-strip">
      {head}
      {info ?? <View style={styles.flex} />}
      {keys}
    </Panel>
  );
}

function SendKey({
  answers,
  chats,
  sending,
  onPress,
  style,
}: {
  answers: number;
  chats: number;
  sending: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  const lit = answers > 0;
  const countText = lit ? t("board.sendCount", { answers, count: chats }) : null;
  const trailing = useMemo(
    () =>
      countText ? (
        <Text style={styles.sendCount} numberOfLines={1}>
          {countText}
        </Text>
      ) : null,
    [countText],
  );
  return (
    <Key
      label={t("board.send")}
      tone={lit ? "lit" : "dark"}
      lamp="off"
      disabled={!lit || sending}
      onPress={onPress}
      style={[styles.send, style]}
      testID="board-send"
      accessibilityLabel={t("board.sendLabel", { answers, count: chats })}
      trailing={trailing}
    />
  );
}

function ClockReadout({ style }: { style?: StyleProp<ViewStyle> }): ReactElement {
  const now = useNow();
  const { i18n } = useTranslation();
  const time = new Date(now).toLocaleTimeString(i18n.language, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <Readout style={style} testID="board-clock">
      {time}
    </Readout>
  );
}

function WaitTimer({
  since,
  large = false,
  tone = "ask",
}: {
  since: number | null;
  large?: boolean;
  tone?: "ask" | "green";
}): ReactElement | null {
  const now = useNow();
  if (since === null) return null;
  return (
    <Readout tone={tone} textStyle={large ? styles.waitLarge : styles.waitSmall}>
      {formatElapsed(now - since)}
    </Readout>
  );
}

function BigArea({
  mode,
  chats,
  focus,
  otherCount,
  answerFor,
  hostLabels,
  onNextChat,
  onHeadBottom,
  gauges,
  jobs,
  todoRun,
  onCloseTodo,
}: {
  mode: BoardMode;
  chats: readonly NeedsYouChat[];
  focus: NeedsYouChat | null;
  otherCount: number;
  answerFor: AnswerFor;
  hostLabels: ReadonlyMap<string, string>;
  onNextChat: () => void;
  onHeadBottom: (bottom: number | null) => void;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  /** A to-do's run the owner opened: it takes the big area until it ends or he closes it. */
  todoRun: { todo: BoardTodo; label: string } | null;
  onCloseTodo: () => void;
}): ReactElement {
  const phone = mode === "phone";
  let content: ReactElement;
  if (todoRun)
    content = (
      <TodoRunView
        todo={todoRun.todo}
        label={todoRun.label}
        hostLabel={hostLabels.get(todoRun.todo.row.serverId) ?? todoRun.todo.row.serverId}
        phone={phone}
        onClose={onCloseTodo}
      />
    );
  else if (focus)
    content = (
      <RoundView
        phone={phone}
        chat={focus}
        chats={chats}
        otherCount={otherCount}
        answerFor={answerFor}
        hostLabel={hostLabels.get(focus.serverId) ?? focus.serverId}
        onNextChat={onNextChat}
        onHeadBottom={onHeadBottom}
      />
    );
  else content = <IdleView phone={phone} gauges={gauges} jobs={jobs} />;
  return (
    <Panel style={[styles.big, phone ? styles.bigPhone : styles.flex]} testID="board-big">
      {content}
    </Panel>
  );
}

function IdleView({
  phone,
  gauges,
  jobs,
}: {
  phone: boolean;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
}): ReactElement {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const date = new Date(now);
  return (
    <View style={styles.idle} testID="board-idle">
      <View style={styles.idleClockRow}>
        <Readout textStyle={phone ? styles.idleClockPhone : styles.idleClock}>
          {date.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" })}
        </Readout>
        <View style={styles.idleDate}>
          <Text style={[styles.idleDay, phone ? styles.idleDayPhone : null]}>
            {date.toLocaleDateString(i18n.language, { weekday: "long" })}
          </Text>
          <Text style={styles.idleDateText}>
            {date.toLocaleDateString(i18n.language, {
              day: "numeric",
              month: "long",
              year: "numeric",
            })}
          </Text>
        </View>
      </View>
      {gauges.length > 0 ? (
        <View style={styles.idleGauges} testID="board-idle-limits">
          {gauges.map((gauge) => (
            <SegmentGauge key={gauge.key} gauge={gauge} large={!phone} />
          ))}
        </View>
      ) : null}
      {jobs.length > 0 ? (
        <View style={styles.idleScript}>
          <ScriptJobReadout jobs={jobs} large={!phone} />
        </View>
      ) : null}
      <View style={styles.idleNote}>
        <Lamp on={false} />
        <Text style={[styles.idleText, phone ? styles.idleTextPhone : null]}>
          {t("board.idle")}
        </Text>
      </View>
    </View>
  );
}

function RoundView({
  phone,
  chat,
  chats,
  otherCount,
  answerFor,
  hostLabel,
  onNextChat,
  onHeadBottom,
}: {
  phone: boolean;
  chat: NeedsYouChat;
  chats: readonly NeedsYouChat[];
  otherCount: number;
  answerFor: AnswerFor;
  hostLabel: string;
  onNextChat: () => void;
  onHeadBottom: (bottom: number | null) => void;
}): ReactElement {
  const { t } = useTranslation();
  const questions = useMemo(() => listBoardQuestions(chat), [chat]);
  const headRef = useRef<View>(null);
  const handleHeadLayout = useCallback(() => {
    headRef.current?.measureInWindow((_x, y, _width, height) => onHeadBottom(y + height));
  }, [onHeadBottom]);
  useEffect(() => () => onHeadBottom(null), [onHeadBottom]);
  const answeredCount = questions.filter((entry) =>
    isQuestionAnswered(answerFor(chat.serverId, entry.agentId, entry.question)),
  ).length;
  const handleOpenChat = useCallback(
    () => navigateToWorkspace({ serverId: chat.serverId, workspaceId: chat.workspaceId }),
    [chat.serverId, chat.workspaceId],
  );
  const body = (
    <RoundBody
      phone={phone}
      chat={chat}
      questions={questions}
      answerFor={answerFor}
      onOpenChat={handleOpenChat}
    />
  );

  return (
    <View style={phone ? null : styles.flex} testID={`board-chat-${chat.workspaceId}`}>
      <View
        ref={headRef}
        onLayout={handleHeadLayout}
        style={[styles.head, phone ? styles.headPhone : null]}
      >
        <View style={styles.headText}>
          <View style={styles.crumb}>
            <Text style={[styles.crumbText, phone ? styles.crumbTextPhone : null]}>
              {chat.projectName ? `${chat.projectName}  ›  ` : ""}
              <Text style={styles.crumbTitle}>{chat.title}</Text>
            </Text>
            <HostChip label={hostLabel} />
          </View>
          {questions.length > 0 ? (
            <View style={styles.meta}>
              <Text style={styles.metaText}>
                {t("board.questions", { count: questions.length })}
                {answeredCount > 0 ? (
                  <Text style={styles.metaAnswered}>
                    {`  ·  ${t("board.answered", { count: answeredCount })}`}
                  </Text>
                ) : null}
              </Text>
              <QuestionLamps chat={chat} answerFor={answerFor} />
            </View>
          ) : null}
        </View>
        <View style={[styles.headSide, phone ? styles.headSidePhone : null]}>
          <View style={styles.waitBox}>
            <Engraved style={styles.waitLabel}>{t("board.waiting")}</Engraved>
            <WaitTimer since={chat.waitingSince} large={!phone} />
          </View>
          <Key
            label={t("board.openChat")}
            small
            onPress={handleOpenChat}
            testID="board-open-chat"
          />
        </View>
      </View>
      {phone ? (
        <View style={styles.bodyPhone}>{body}</View>
      ) : (
        <ScrollView
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
          keyboardShouldPersistTaps="handled"
        >
          {body}
        </ScrollView>
      )}
      <RoundFoot
        phone={phone}
        chat={chat}
        chats={chats}
        hasQuestions={questions.length > 0}
        otherCount={otherCount}
        answerFor={answerFor}
        onNextChat={onNextChat}
      />
    </View>
  );
}

/** Takes the agent's pick on every listed question, keeping files already attached. */
function takePicks(picks: readonly PickToTake[]): void {
  for (const { serverId, agentId, questionId, files } of picks) {
    saveQuestionAnswer({ serverId, agentId, questionId, answer: { pick: true, text: "", files } });
  }
}

function RoundBody({
  phone,
  chat,
  questions,
  answerFor,
  onOpenChat,
}: {
  phone: boolean;
  chat: NeedsYouChat;
  questions: ReturnType<typeof listBoardQuestions>;
  answerFor: AnswerFor;
  onOpenChat: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(chat.serverId);
  const hasCards = questions.length > 0 || chat.permissions.length > 0;
  return (
    <View style={styles.cards}>
      {chat.permissions.map((permission) => (
        <View key={permission.key} style={styles.permission}>
          <Engraved>{t("board.permission")}</Engraved>
          {/* The shared permission card, in the dark theme so it sits on the board. */}
          <ScopedTheme name="dark">
            <PermissionRequestCard permission={permission} client={client} />
          </ScopedTheme>
        </View>
      ))}
      {chat.waitingCommands.length > 0 ? (
        <Text style={[styles.notice, phone ? styles.noticePhone : null]}>
          {t("needsYou.commandsWaiting", { commands: chat.waitingCommands.join(", ") })}
        </Text>
      ) : null}
      {!hasCards && chat.waitingCommands.length === 0 ? (
        <View style={styles.proseAsk}>
          <Text style={[styles.notice, phone ? styles.noticePhone : null]}>
            {t("needsYou.answerInChat")}
          </Text>
          <Key
            label={t("board.openChat")}
            tone="lit"
            onPress={onOpenChat}
            testID="board-open-chat-lit"
          />
        </View>
      ) : null}
      {questions.map((entry) => (
        <BoardQuestionCard
          key={entry.key}
          serverId={chat.serverId}
          agentId={entry.agentId}
          question={entry.question}
          answer={answerFor(chat.serverId, entry.agentId, entry.question)}
        />
      ))}
    </View>
  );
}

function RoundFoot({
  phone,
  chat,
  chats,
  hasQuestions,
  otherCount,
  answerFor,
  onNextChat,
}: {
  phone: boolean;
  chat: NeedsYouChat;
  chats: readonly NeedsYouChat[];
  hasQuestions: boolean;
  otherCount: number;
  answerFor: AnswerFor;
  onNextChat: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const chatPicks = useMemo(() => listPicksToTake([chat], answerFor), [answerFor, chat]);
  const allPicks = useMemo(() => listPicksToTake(chats, answerFor), [answerFor, chats]);
  const handleChatPicks = useCallback(() => takePicks(chatPicks), [chatPicks]);
  const handleAllPicks = useCallback(() => takePicks(allPicks), [allPicks]);
  const arrow = useMemo(() => <Text style={styles.arrow}>›</Text>, []);
  return (
    <View style={[styles.foot, phone ? styles.footPhone : null]}>
      {hasQuestions ? (
        <Key
          label={t("board.allPicks")}
          tone={chatPicks.length > 0 ? "lit" : "dark"}
          disabled={chatPicks.length === 0}
          onPress={handleChatPicks}
          style={phone ? styles.footKeyPhone : null}
          testID="board-all-picks"
        />
      ) : null}
      <HoldKey
        label={t("board.allPicksAllChats")}
        hint={t("board.hold")}
        disabled={allPicks.length === 0}
        onConfirm={handleAllPicks}
        testID="board-all-picks-all-chats"
      />
      {!phone && otherCount > 0 ? (
        <Text style={styles.othersLabel}>{t("board.othersWaiting", { count: otherCount })}</Text>
      ) : (
        <View style={phone ? null : styles.flex} />
      )}
      <Key
        label={t("board.nextChat")}
        lamp={otherCount > 0 ? "on" : "off"}
        disabled={otherCount === 0}
        onPress={onNextChat}
        trailing={arrow}
        style={phone ? styles.footKeyPhone : null}
        testID="board-next-chat"
      />
    </View>
  );
}

function QuestionLamps({
  chat,
  answerFor,
}: {
  chat: NeedsYouChat;
  answerFor: AnswerFor;
}): ReactElement {
  return (
    <View style={styles.lamps}>
      {listBoardQuestions(chat).map((entry) => (
        <Lamp
          key={entry.key}
          small
          on
          tone={
            isQuestionAnswered(answerFor(chat.serverId, entry.agentId, entry.question))
              ? "green"
              : "ask"
          }
        />
      ))}
    </View>
  );
}

function CountsPanel({
  needYou,
  working,
  flashing,
}: {
  needYou: number;
  working: number;
  flashing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Panel style={styles.counts}>
      <Annunciator
        count={needYou}
        label={t("board.needYou")}
        tone="ask"
        flashing={flashing}
        testID="board-count-need-you"
      />
      <Annunciator
        count={working}
        label={t("board.working")}
        tone="green"
        testID="board-count-working"
      />
    </Panel>
  );
}

function RailBlock({
  title,
  count,
  empty,
  scrolls,
  style,
  children,
  testID,
}: {
  title: string;
  count: number;
  empty: string;
  scrolls: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactElement[];
  testID: string;
}): ReactElement {
  const rows = children.length > 0 ? children : <Text style={styles.none}>{empty}</Text>;
  return (
    <Panel style={[styles.block, style]} testID={testID}>
      <View style={styles.blockHead}>
        <Engraved>{title}</Engraved>
        <Text style={styles.blockCount}>{count}</Text>
      </View>
      {scrolls ? (
        <ScrollView style={styles.blockScroll} contentContainerStyle={styles.blockRows}>
          {rows}
        </ScrollView>
      ) : (
        <View style={styles.blockRows}>{rows}</View>
      )}
    </Panel>
  );
}

function NextUpBlock({
  chats,
  answerFor,
  hostLabels,
  onFocus,
  scrolls,
  style,
}: {
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  hostLabels: ReadonlyMap<string, string>;
  onFocus: (key: string) => void;
  scrolls: boolean;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <RailBlock
      title={t("board.nextUp")}
      count={chats.length}
      empty={t("board.nothingElse")}
      scrolls={scrolls}
      style={style}
      testID="board-next-up"
    >
      {chats.map((chat) => (
        <NextUpRow
          key={chat.key}
          chat={chat}
          answerFor={answerFor}
          hostLabel={hostLabels.get(chat.serverId) ?? chat.serverId}
          onFocus={onFocus}
        />
      ))}
    </RailBlock>
  );
}

function NextUpRow({
  chat,
  answerFor,
  hostLabel,
  onFocus,
}: {
  chat: NeedsYouChat;
  answerFor: AnswerFor;
  hostLabel: string;
  onFocus: (key: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onFocus(chat.key), [chat.key, onFocus]);
  const kind = describeAsk(chat, t);
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="button"
      testID={`board-next-${chat.workspaceId}`}
      style={styles.row}
      highlightStyle={styles.rowPressed}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {chatLabel(chat)}
        </Text>
        <View style={styles.rowSub}>
          <HostChip label={hostLabel} small />
          <Text style={styles.rowSubText} numberOfLines={1}>
            {kind}
          </Text>
        </View>
      </View>
      <View style={styles.rowSide}>
        <WaitTimer since={chat.waitingSince} />
        <QuestionLamps chat={chat} answerFor={answerFor} />
      </View>
    </PressHighlight>
  );
}

/** What a waiting chat asks for, in the few words a Next up row has room for. */
function describeAsk(chat: NeedsYouChat, t: TFunction): string {
  const questionCount = listBoardQuestions(chat).length;
  if (questionCount > 0) return t("board.questions", { count: questionCount });
  if (chat.permissions.length > 0) return t("board.permissionShort");
  if (chat.waitingCommands.length > 0) return chat.waitingCommands.join(", ");
  return t("board.inReply");
}

function RunningBlock({
  chats,
  hostLabels,
  scrolls,
  style,
}: {
  chats: readonly WorkingChat[];
  hostLabels: ReadonlyMap<string, string>;
  scrolls: boolean;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <RailBlock
      title={t("board.runningNow")}
      count={chats.length}
      empty={t("board.nothingRunning")}
      scrolls={scrolls}
      style={style}
      testID="board-running"
    >
      {chats.map((chat) => (
        <View key={chat.key} style={styles.row} testID={`board-running-${chat.workspaceId}`}>
          <Lamp on tone="green" small />
          <View style={styles.rowText}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {chatLabel(chat)}
            </Text>
            <View style={styles.rowSub}>
              <HostChip label={hostLabels.get(chat.serverId) ?? chat.serverId} small />
            </View>
          </View>
          <WaitTimer since={chat.runningSince} tone="green" />
        </View>
      ))}
    </RailBlock>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: BOARD.background,
  },
  flex: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  boardGap: {
    gap: 12,
  },
  wideRow: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
    gap: 12,
  },
  wideMain: {
    flex: 2,
    minWidth: 0,
  },
  wideRail: {
    flex: 1,
    minWidth: 330,
    gap: 8,
  },
  railBlockWide: {
    flexShrink: 1,
    minHeight: 0,
  },
  railBlockTall: {
    flex: 1,
    minWidth: 0,
  },
  tallRail: {
    flexDirection: "row",
    gap: 12,
    maxHeight: 280,
  },
  todosTall: {
    maxHeight: 220,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingBottom: 6,
    backgroundColor: "#141519",
    borderBottomWidth: 1,
    borderBottomColor: "#050506",
    boxShadow: "0 1px 0 rgba(255,255,255,0.05)",
  },
  topTitle: {
    flex: 1,
    color: BOARD.text,
    fontSize: 16,
    fontWeight: "700",
  },
  topClock: {
    alignSelf: "center",
  },
  phoneContent: {
    gap: 12,
    paddingTop: 12,
    paddingHorizontal: 10,
  },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 12,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 8,
    paddingBottom: 6,
    paddingLeft: 12,
    paddingRight: 10,
  },
  stripTall: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 10,
  },
  stripRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  stripTitle: {
    gap: 4,
    alignItems: "flex-start",
  },
  stripInfo: {
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },
  stripGauges: {
    width: 2 * 158 + 12,
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 4,
  },
  stripKeys: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  stripPhone: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 14,
    rowGap: 10,
    paddingTop: 10,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  send: {
    minWidth: 184,
  },
  sendPhone: {
    flex: 1,
    minWidth: 0,
  },
  sendCount: {
    color: BOARD.askInk,
    fontFamily: theme.fontFamily.mono,
    fontSize: 13.5,
    fontWeight: "700",
  },
  big: {
    paddingTop: 20,
    paddingHorizontal: 24,
    paddingBottom: 12,
    overflow: "hidden",
  },
  bigPhone: {
    paddingTop: 14,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  head: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
  },
  headPhone: {
    flexDirection: "column",
    gap: 10,
  },
  headText: {
    flex: 1,
    minWidth: 0,
    gap: 8,
    paddingTop: 2,
    paddingLeft: 6,
  },
  crumb: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 9,
  },
  crumbText: {
    flexShrink: 1,
    color: "#cfcfd7",
    fontSize: 17,
  },
  crumbTextPhone: {
    fontSize: 14.5,
  },
  crumbTitle: {
    color: "#ffffff",
    fontWeight: "600",
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  metaText: {
    color: "#b9b9c2",
    fontSize: 14,
  },
  metaAnswered: {
    color: BOARD.greenText,
    fontWeight: "600",
  },
  lamps: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexWrap: "wrap",
  },
  headSide: {
    alignItems: "flex-end",
    gap: 10,
  },
  headSidePhone: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    alignSelf: "stretch",
    paddingLeft: 2,
  },
  waitBox: {
    alignItems: "flex-end",
    gap: 4,
  },
  waitLabel: {
    fontSize: 10.5,
  },
  waitLarge: {
    fontSize: 40,
    lineHeight: 46,
    letterSpacing: -1,
  },
  waitSmall: {
    fontSize: 13,
  },
  body: {
    flex: 1,
    minHeight: 0,
    marginTop: 14,
  },
  bodyContent: {
    paddingHorizontal: 4,
    paddingBottom: 8,
  },
  bodyPhone: {
    marginTop: 10,
  },
  cards: {
    gap: 12,
  },
  permission: {
    gap: 8,
  },
  proseAsk: {
    gap: 16,
    alignItems: "flex-start",
  },
  notice: {
    color: "#c9c9d2",
    fontSize: 19,
    lineHeight: 28,
    paddingHorizontal: 6,
  },
  noticePhone: {
    fontSize: 15.5,
    lineHeight: 22,
    paddingHorizontal: 2,
  },
  foot: {
    flexDirection: "row",
    alignItems: "flex-start",
    flexWrap: "wrap",
    gap: 12,
    paddingTop: 12,
    marginHorizontal: -24,
    paddingHorizontal: 24,
    borderTopWidth: 1,
    borderTopColor: "#0a0a0c",
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.05)",
  },
  footPhone: {
    marginTop: 6,
    marginHorizontal: -14,
    paddingHorizontal: 14,
    gap: 10,
  },
  footKeyPhone: {
    flexGrow: 1,
  },
  othersLabel: {
    flex: 1,
    alignSelf: "center",
    textAlign: "right",
    color: BOARD.muted,
    fontSize: 12.5,
  },
  arrow: {
    color: BOARD.keyInk,
    fontSize: 22,
    lineHeight: 22,
    fontWeight: "500",
    marginTop: -3,
  },
  idle: {
    gap: 22,
  },
  idleClockRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
    flexWrap: "wrap",
  },
  idleClock: {
    fontSize: 58,
    lineHeight: 64,
    letterSpacing: -1,
  },
  idleClockPhone: {
    fontSize: 36,
    lineHeight: 42,
  },
  idleDate: {
    gap: 2,
  },
  idleDay: {
    color: BOARD.text,
    fontSize: 22,
    fontWeight: "600",
  },
  idleDayPhone: {
    fontSize: 17,
  },
  idleDateText: {
    color: BOARD.muted,
    fontSize: 15,
  },
  idleGauges: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 28,
    rowGap: 14,
    paddingLeft: 6,
  },
  idleScript: {
    paddingLeft: 6,
  },
  idleNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 6,
  },
  idleText: {
    color: "#c9c9d2",
    fontSize: 22,
  },
  idleTextPhone: {
    fontSize: 17,
  },
  counts: {
    flexDirection: "row",
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  block: {
    gap: 6,
    paddingTop: 8,
    paddingHorizontal: 12,
    paddingBottom: 10,
  },
  blockHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    height: 16,
  },
  blockCount: {
    color: "#e6e6ee",
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
  },
  blockScroll: {
    flexShrink: 1,
    minHeight: 0,
  },
  blockRows: {
    gap: 6,
  },
  none: {
    color: BOARD.muted,
    fontSize: 13,
    paddingHorizontal: 10,
    paddingTop: 2,
    paddingBottom: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BOARD.rowBorder,
    backgroundColor: BOARD.row,
    boxShadow: "inset 0 1px 3px rgba(0,0,0,0.7)",
  },
  rowPressed: {
    transform: [{ scale: 0.985 }],
    backgroundColor: "#16161b",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowTitle: {
    color: BOARD.text,
    fontSize: 14.5,
    fontWeight: "500",
  },
  rowSub: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  rowSubText: {
    flexShrink: 1,
    color: BOARD.muted,
    fontSize: 12,
  },
  rowSide: {
    alignItems: "flex-end",
    gap: 6,
  },
}));
