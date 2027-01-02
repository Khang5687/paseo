import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { router, type Href } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PermissionRequestCard } from "@/agent-stream/view";
import { useAndroidBack } from "@/components/picture-stage";
import { useRegisterAppShellToastChrome } from "@/components/toast-host";
import { PressHighlight } from "@/components/ui/press-highlight";
import {
  compactHeaderInnerHeight,
  HEADER_INNER_HEIGHT,
  HEADER_TOP_PADDING_MOBILE,
  useIsCompactFormFactor,
} from "@/constants/layout";
import { useAppSettings } from "@/hooks/use-settings";
import { useSidebarWorkspacesList } from "@/hooks/use-sidebar-workspaces-list";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { firstAndMore } from "@/needs-you/command-steps";
import type { SendPress } from "@/composer/send-to-chat";
import { listAnsweredAgents, useAnswerFor } from "@/needs-you/send-every-chat";
import { useNeedsYouChats, useOwnerTodos } from "@/needs-you/use-needs-you";
import { isQuestionAnswered } from "@/questions/answer-message";
import { listPicksToTake } from "@/questions/take-picks";
import { useAnswersSend, type AnswersSendButton } from "@/questions/use-answers-send";
import { KeyboardRoom } from "@/keyboard/shift";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import { useLastWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { buildHostRootRoute, buildNewWorkspaceRoute } from "@/utils/host-routes";
import { AlertEdge, useBoardAlert, WashLayer } from "./alert-view";
import {
  afterTyping,
  AnswerScrollView,
  AnswerTypingArea,
  CardWithBoxes,
  useTypingInLittleRoom,
} from "./answer-typing";
import { BoardAwayLine, useIdleWords } from "./away-line";
import { BOARD } from "./board-colors";
import { useBoardSend } from "./board-send";
import type { CatchUpCounts, CatchUpKind } from "./catch-up";
import { CatchUpLine } from "./catch-up-line";
import { BoardChatPhone, BoardChatSplit, SheetQuestion } from "./chat-layout";
import type { BoardChatTarget } from "./chat-side";
import { CommandCard } from "./command-card";
import { releaseBoardAudio, setBoardFeedbackSettings } from "./feedback";
import { SegmentGauge, useBoardGauges } from "./gauge";
import type { BoardGauge } from "./gauges";
import { describeHeldChat, heldLine, HeldView, type HeldChat } from "./held-view";
import { HoldKey, Key, KeyLegendContext } from "./keycap";
import {
  allChatsAnswered,
  countReadyToSend,
  hideSentQuestions,
  findSendFailure,
  isChatFullyAnswered,
  listBoardQuestions,
  listWorkingChats,
  nextChatKey,
  type BoardQueue,
  type SentQuestions,
  type WorkingChat,
} from "./model";
import { LeftReplies, useTypedReplies } from "./left-replies";
import { openChatOnBoard, openFullChat } from "./open";
import { Annunciator, ElapsedReadout, Engraved, HostChip, Lamp, Panel, Readout } from "./parts";
import {
  closeBoardChat,
  focusBoardChat,
  leaveBoardFor,
  openFocusedChat,
  releaseBoardChat,
  setBoardSent,
  setBoardView,
  setQuestionUp,
  showRound,
  useBoardPlace,
  type BoardView,
} from "./place-store";
import { findProjectViewKey, groupProjectChats } from "./projects";
import { ProjectView } from "./project-view";
import { BoardQuestionCard } from "./question-card";
import type { ReadyChat } from "./ready";
import { ReadyView, useReadyChats } from "./ready-view";
import type { BoardReply } from "./reply-store";
import { ReviewView } from "./review-view";
import { listReviewGroups } from "./review";
import {
  ScriptJobReadout,
  ScriptLogView,
  useRunningScriptJobs,
  type BoardScriptJob,
} from "./script-jobs";
import { BoardSettingsPanel } from "./settings-panel";
import { StreetStack } from "./scene/street-stack";
import { TodoBlock, TodoRunView, type TodoRunFocus } from "./todo-block";
import {
  bigCommandTodos,
  buildBoardTodos,
  shownTodoRun,
  type BigTodo,
  type BoardTodo,
  type BoardTodoRun,
} from "./todos";
import { describeAsk, describeQuestionBar } from "./question-bar";
import { SendFailureNote } from "./send-failure-note";
import { takePicks } from "./take-picks";
import { useBoardChats } from "./use-board-chats";
import { useBoardRound, waitingChatTarget } from "./use-board-round";
import { MINUTE_MS, useBoardKeepAwake, useNow } from "./use-now";
import { BoardMarkUpPad } from "./markup-pad";
import { BigViewHead, KeptScrollView, ProjectLink, ProjectLinksContext } from "./view-parts";
import { WideBoard } from "./wide/board-wide";
import { WIDE_GAP } from "./wide/layout";
import { boardText } from "./text-size";

// The control board (docs/control-board.md): a full-screen cockpit for the iPad and the phone.
// The big area answers one waiting chat at a time; the rail shows what else waits and what runs;
// one SEND answers every chat. It reads and writes what Needs you does.

/**
 * `wide`: an iPad either way up and a Mac window (wide/board-wide.tsx). `low`: a phone on its side,
 * where the board is one page over the strip of keys. `split`: that phone with a chat beside its
 * question, or with the Mark up pad.
 */
type BoardMode = "wide" | "phone" | "low" | "split";
const LOW_BOARD_HEIGHT = 500;
const MOST_GAUGES: Record<BoardMode, number> = { wide: 4, phone: 2, low: 4, split: 4 };

function isLowWindow({ width, height }: { width: number; height: number }): boolean {
  return width > height && height < LOW_BOARD_HEIGHT;
}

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

function resolveBoardMode(input: {
  isLow: boolean;
  isCompact: boolean;
  isPage: boolean;
}): BoardMode {
  if (input.isLow && input.isPage) return "low";
  if (input.isCompact) return "phone";
  return input.isLow ? "split" : "wide";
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

const ALL_HOSTS: readonly string[] = [];

function useBoardTodos(): BoardTodo[] {
  const ownerTodos = useOwnerTodos();
  const runningHostsKey = useSessionStore(selectHostsRunningTodoCommands);
  return useMemo(() => {
    const runningHosts = new Set(runningHostsKey.split("\n"));
    return buildBoardTodos(ownerTodos, (serverId) => runningHosts.has(serverId));
  }, [ownerTodos, runningHostsKey]);
}

/** The board's projects, as the sidebar groups them, and how a chat finds its project. */
function useBoardProjects() {
  const { projects, isInitialLoad } = useSidebarWorkspacesList({ hostFilters: ALL_HOSTS });
  const viewKeyFor = useCallback(
    (place: { serverId: string; projectId: string | null }) => findProjectViewKey(projects, place),
    [projects],
  );
  return { projects, isInitialLoad, viewKeyFor };
}

function useTodoRun(view: BoardView, todos: readonly BoardTodo[]): BoardTodoRun | null {
  const [last, setLast] = useState<BoardTodoRun | null>(null);
  const todoRun = useMemo(
    () => (view.kind === "todo" ? shownTodoRun(view, todos, last) : null),
    [last, todos, view],
  );
  if (todoRun && todoRun !== last) setLast(todoRun);
  // Opened after its to-do was ticked off: there is nothing to show.
  useEffect(() => {
    if (view.kind === "todo" && !todoRun) showRound();
  }, [todoRun, view.kind]);
  return todoRun;
}

/** The wide board runs a command beside its chat; every other view takes the chat's place. */
function showsChat(view: BoardView): boolean {
  return view.kind === "round" || view.kind === "todo";
}

/** What lies over the whole board: the alert's edge and the settings. */
function BoardOverlays({
  edge,
  phone,
  settingsOpen,
  bottomInset,
  onCloseSettings,
}: {
  edge: boolean;
  phone: boolean;
  settingsOpen: boolean;
  bottomInset: number;
  onCloseSettings: () => void;
}): ReactElement {
  return (
    <>
      {edge ? <AlertEdge phone={phone} /> : null}
      {settingsOpen ? (
        <BoardSettingsPanel phone={phone} bottomInset={bottomInset} onClose={onCloseSettings} />
      ) : null}
    </>
  );
}

function openCatchUp(kind: CatchUpKind): void {
  if (kind === "waiting") showRound();
  else afterTyping(() => setBoardView({ kind: "ready", filter: kind }));
}

function openReady(): void {
  afterTyping(() => setBoardView({ kind: "ready", filter: "all" }));
}

function openReview(): void {
  afterTyping(() => setBoardView({ kind: "review" }));
}

function openScriptLog(key: string): void {
  afterTyping(() => setBoardView({ kind: "script", key }));
}

/** Shows the chat in focus beside its question. */
function openRoundChat(chat: NeedsYouChat): void {
  const target = waitingChatTarget(chat);
  if (target) openFocusedChat(target);
  else openFullChat(chat);
}

/**
 * A SEND that answered everything the open chat asked takes both sides to the next chat. The wide
 * board stays on it, with Next chat lit, until nothing waits.
 */
function moveOnFromAnswered(
  chats: readonly NeedsYouChat[],
  sent: SentQuestions,
  wide: boolean,
): void {
  const shownKey = useBoardPlace.getState().chatShown?.key;
  const waits = (list: readonly NeedsYouChat[]) => list.some((chat) => chat.key === shownKey);
  const left = hideSentQuestions(chats, sent);
  if (waits(chats) && !waits(left) && (!wide || left.length === 0)) releaseBoardChat();
}

/** Android's Back lowers the phone's question, then closes the chat, before it leaves the board. */
function stepBackFromChat(): void {
  if (useBoardPlace.getState().questionUp) setQuestionUp(false);
  else closeBoardChat();
}

function runTodo(focus: TodoRunFocus): void {
  afterTyping(() => setBoardView({ kind: "todo", key: focus.key, label: focus.label }));
}

function BoardContent(): ReactElement {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const boardSettings = settings.controlBoard;
  useBoardKeepAwake(settings.startInBoard);
  useEffect(() => setBoardFeedbackSettings(boardSettings), [boardSettings]);
  useEffect(() => releaseBoardAudio, []);
  useEffect(() => leaveBoardFor(null), []);
  const viewport = useViewportSnapshot();
  const isCompact = useIsCompactFormFactor();
  // Top and bottom only: the window's shell already keeps the board off the sides.
  const insets = viewport.safeArea;

  const waiting = useNeedsYouChats();
  const { alert, flashing, onTouch } = useBoardAlert(waiting, boardSettings.settleMs);
  const chats = useBoardChats();
  const view = useBoardPlace((state) => state.view);
  const isLow = isLowWindow(viewport);
  const wide = !isCompact && !isLow;
  const round = useBoardRound(chats, wide);
  const { queue } = round;
  const { side } = round;
  // A chat beside the question, and the Mark up pad, take the whole height by themselves.
  const isPage = side === null && view.kind !== "markup";
  const mode = resolveBoardMode({ isLow, isCompact, isPage });
  useAndroidBack(side !== null && !wide, stepBackFromChat);
  const { sending, shownAnswerFor: answerFor, send } = useBoardSend(useAnswerFor());
  const { toSend: replies, left: leftReplies } = useTypedReplies();
  const ready = useMemo(
    () => countReadyToSend(chats, answerFor, replies),
    [answerFor, chats, replies],
  );
  const sendFailures = useBoardPlace((state) => state.sendFailures);
  const working = useWorkingChats();
  const readyChats = useReadyChats();
  const hostLabels = useHostLabels();
  const hosts = useHosts();
  const lastSelection = useLastWorkspaceSelection();
  const { gauges, readers: gaugeReaders } = useBoardGauges(MOST_GAUGES[mode]);
  const { jobs, readers: jobReaders } = useRunningScriptJobs();
  const projects = useBoardProjects();
  const todos = useBoardTodos();
  const todoRun = useTodoRun(view, todos);
  const catchUp = useMemo(
    () => ({
      waiting: chats.length,
      finished: readyChats.filter((chat) => chat.kind === "finished").length,
      failed: readyChats.filter((chat) => chat.kind === "failed").length,
    }),
    [chats.length, readyChats],
  );

  const scrollRef = useRef<ScrollView>(null);
  // A new view in the big area starts at its top, and so does another chat he picked: on the phone
  // the big area is the page's top, out of sight from the Next up row he tapped. It jumps there: a
  // glide that is still on its way takes the page from the box he types in.
  const focusKey = useBoardPlace((state) => state.focusKey);
  const shown = useRef({ view, focusKey });
  useEffect(() => {
    if (shown.current.view === view && shown.current.focusKey === focusKey) return;
    shown.current = { view, focusKey };
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [focusKey, view]);

  const runningTop = useRef(0);
  const handleRunningLayout = useCallback((event: LayoutChangeEvent) => {
    runningTop.current = event.nativeEvent.layout.y;
  }, []);
  const showRunning = useCallback(
    () => scrollRef.current?.scrollTo({ y: runningTop.current, animated: true }),
    [],
  );

  const [headBottom, setHeadBottom] = useState<number | null>(null);
  // Measured in the window: add the scroll, so the toast clears the head where it sits unscrolled.
  const handleHeadBottom = useCallback(
    (bottom: number | null) =>
      setHeadBottom(
        bottom === null ? null : bottom + (useBoardPlace.getState().scroll[PAGE_SCROLL] ?? 0),
      ),
    [],
  );
  useBoardToastClearance(headBottom, insets.top);
  const [stripHeight, setStripHeight] = useState(0);
  const handleStripLayout = useCallback(
    (event: LayoutChangeEvent) => setStripHeight(event.nativeEvent.layout.height),
    [],
  );

  const [settingsOpen, setSettingsOpen] = useState(false);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const handleNewChat = useCallback(() => router.push(buildNewWorkspaceRoute()), []);
  // A touch anywhere ends the alert; the board never claims the touch.
  const handleTouchCapture = useCallback(() => {
    onTouch();
    return false;
  }, [onTouch]);

  const sendAndHide = useCallback(
    (press: SendPress) => {
      // The review empties chat by chat as the answers go, so it closes first.
      if (useBoardPlace.getState().view.kind === "review") showRound();
      void send(press, chats, replies, (questions) => {
        const sent = new Map(useBoardPlace.getState().sent);
        const answered = new Set(questions);
        for (const chat of chats) {
          const to = { chatKey: chat.key, waitingSince: chat.waitingSince };
          for (const { key } of listBoardQuestions(chat)) if (answered.has(key)) sent.set(key, to);
        }
        setBoardSent(sent);
        moveOnFromAnswered(chats, sent, wide);
      });
    },
    [chats, replies, send, wide],
  );
  const sendButton = useAnswersSend({
    chats: useMemo(
      () => [...listAnsweredAgents(chats, answerFor), ...replies],
      [answerFor, chats, replies],
    ),
    label: t("board.sendLabel", { answers: ready.answers, count: ready.chats }),
    onSend: useCallback((press: SendPress) => afterTyping(() => sendAndHide(press)), [sendAndHide]),
  });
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
  const streetSource = useMemo(
    () => ({
      projects: projects.projects,
      loading: projects.isInitialLoad,
      waiting: chats,
      working,
      ready: readyChats,
      gauges,
    }),
    [chats, gauges, projects.isInitialLoad, projects.projects, readyChats, working],
  );
  const held = describeHeldChat(side?.key, readyChats, working);
  const lists = useMemo(
    () => ({ waiting: chats, ready: readyChats, working, todos }),
    [chats, readyChats, todos, working],
  );
  const bigProps: BigAreaProps = {
    mode,
    view,
    chats,
    queue,
    side,
    held,
    answerFor,
    hostLabels,
    onHeadBottom: handleHeadBottom,
    gauges,
    jobs,
    todos,
    todoRun,
    replies,
    readyChats,
    working,
    projects,
    catchUp,
  };
  const washing = alert.phase === "wash";
  const overlays = (
    <>
      {gaugeReaders}
      {jobReaders}
      <BoardOverlays
        edge={alert.phase === "edge"}
        phone={phone}
        settingsOpen={settingsOpen}
        bottomInset={insets.bottom}
        onCloseSettings={closeSettings}
      />
    </>
  );
  if (mode === "wide") {
    return (
      <ProjectLinksContext.Provider value={projects.viewKeyFor}>
        <KeyLegendContext.Provider value="words">
          <View
            style={[
              styles.root,
              {
                paddingTop: WIDE_GAP + insets.top,
                paddingBottom: WIDE_GAP + insets.bottom,
                paddingHorizontal: WIDE_GAP,
              },
            ]}
            testID="board-screen"
            onStartShouldSetResponderCapture={handleTouchCapture}
          >
            <WashLayer on={washing} />
            <WideBoard
              window={viewport}
              view={view}
              lists={lists}
              answerFor={answerFor}
              hostLabels={hostLabels}
              focus={queue.focus}
              side={side}
              held={held}
              todoRun={todoRun}
              gauges={gauges}
              jobs={jobs}
              flashing={flashing}
              streetSource={streetSource}
              covered={settingsOpen}
              toSend={ready}
              leftReplies={leftReplies}
              sending={sending}
              sendButton={sendButton}
              onBack={handleBack}
              onSettings={openSettings}
              onNewChat={handleNewChat}
              onRun={runTodo}
              onHeadBottom={setHeadBottom}
            >
              {showsChat(view) ? null : <BigListView {...bigProps} phone={false} />}
            </WideBoard>
            {overlays}
          </View>
        </KeyLegendContext.Provider>
      </ProjectLinksContext.Provider>
    );
  }
  const big = <BigArea {...bigProps} />;
  const counts = (
    <CountsPanel
      needYou={chats.length}
      working={working.length}
      ready={readyChats.length}
      catchUp={catchUp}
      flashing={flashing}
      onWorking={showRunning}
    />
  );
  const sendKey = (
    <SendKey
      answers={ready.answers}
      projects={ready.projects}
      sending={sending}
      sendButton={sendButton}
      phone={phone}
    />
  );
  const newChatKey = (
    <Key
      label={t("board.newChat")}
      small={!phone}
      onPress={handleNewChat}
      style={phone ? styles.newChatPhone : null}
      testID="board-new-chat"
    />
  );
  const settingsKey = (
    <Key
      label={t("board.settings")}
      small
      tone="quiet"
      onPress={openSettings}
      testID="board-settings-key"
    />
  );
  // Idle, the big area shows the limits and the script sized up under the clock, so the page
  // leaves them out.
  const pageInfo = round.idle ? null : <PageInfo gauges={gauges} jobs={jobs} />;
  const pageOf = (
    contentStyle: StyleProp<ViewStyle>,
    keyboard: { below: number; covered: number },
  ) => (
    <BoardPage scrollRef={scrollRef} contentStyle={contentStyle} {...keyboard}>
      <BoardAwayLine
        numberOfLines={phone ? 2 : 1}
        style={phone ? styles.awayPhone : styles.awayLow}
      />
      <LeftReplies replies={leftReplies} />
      {big}
      {counts}
      {pageInfo}
      <TodoBlock todos={todos} hostLabels={hostLabels} onRun={runTodo} />
      <NextUpBlock chats={queue.nextUp} answerFor={answerFor} hostLabels={hostLabels} />
      <View onLayout={handleRunningLayout}>
        <RunningBlock chats={working} hostLabels={hostLabels} />
      </View>
    </BoardPage>
  );

  let layout: ReactElement;
  if (phone && side) {
    layout = (
      <View
        style={styles.root}
        testID="board-screen"
        onStartShouldSetResponderCapture={handleTouchCapture}
      >
        <WashLayer on={washing} />
        <BoardChatPhone
          target={side}
          onHeadBottom={setHeadBottom}
          {...describeQuestionBar({
            focus: queue.focus,
            held: t(heldLine(held)),
            notSent: queue.focus !== null && findSendFailure(sendFailures, queue.focus) !== null,
            answerFor,
            t,
          })}
          topInset={insets.top}
          bottomInset={insets.bottom}
        >
          <SheetQuestion bottomInset={insets.bottom}>
            {big}
            <Panel style={[styles.sheetBar, { paddingBottom: 8 + insets.bottom }]}>
              {newChatKey}
              {sendKey}
            </Panel>
          </SheetQuestion>
        </BoardChatPhone>
        {overlays}
      </View>
    );
  } else if (phone) {
    // Taller when its keys take two lines.
    const phoneBar = Math.max(PHONE_BAR + insets.bottom, stripHeight);
    layout = (
      <View
        style={styles.root}
        testID="board-screen"
        onStartShouldSetResponderCapture={handleTouchCapture}
      >
        <WashLayer on={washing} />
        <View style={[styles.topBar, { paddingTop: 6 + insets.top }]}>
          <WashLayer on={washing} testID={null} />
          <Key label={t("board.back")} small onPress={handleBack} testID="board-back" />
          <Text style={styles.topTitle} numberOfLines={1}>
            {t("board.title")}
          </Text>
          {settingsKey}
          <ClockReadout style={styles.topBarClock} />
        </View>
        {/* The street (docs/control-board.md, "The street") sits over the board's own parts. */}
        <StreetStack
          source={streetSource}
          covered={settingsOpen}
          busy={ready.answers > 0 || view.kind === "markup"}
          layout={`phone ${Math.round(viewport.width)}x${Math.round(viewport.height)}`}
          below={phoneBar}
        >
          {pageOf([styles.phoneContent, { paddingBottom: phoneBar + 20 }], {
            below: 0,
            covered: insets.bottom,
          })}
        </StreetStack>
        <View style={styles.bottomBar} onLayout={handleStripLayout}>
          <Panel style={[styles.bottomBarKeys, { paddingBottom: 8 + insets.bottom }]}>
            {newChatKey}
            {sendKey}
          </Panel>
        </View>
        {overlays}
      </View>
    );
  } else {
    const padding = {
      paddingTop: 6 + insets.top,
      paddingBottom: LOW_BOTTOM + insets.bottom,
      paddingHorizontal: 14,
    };
    // Beside the chat the counts stand in the strip, and Settings waits for the board's own page.
    const beside = mode === "split" && side !== null;
    const strip = (
      <BoardStrip onBack={handleBack} counts={beside ? catchUp : null}>
        {beside ? null : settingsKey}
        {newChatKey}
        {sendKey}
      </BoardStrip>
    );
    const belowHeight = stripHeight + LOW_GAP + LOW_BOTTOM;
    let main: ReactElement;
    if (mode === "low") {
      main = pageOf(styles.lowContent, { below: belowHeight, covered: 0 });
    } else if (side) {
      main = (
        <BoardChatSplit
          questionHasHead={queue.focus !== null}
          target={side}
          onHeadBottom={setHeadBottom}
          belowHeight={belowHeight}
        >
          {big}
        </BoardChatSplit>
      );
    } else {
      // The Mark up pad: a picture needs all the width this low window has.
      main = big;
    }
    layout = (
      <View
        style={[styles.root, styles.lowGap, padding]}
        testID="board-screen"
        onStartShouldSetResponderCapture={handleTouchCapture}
      >
        <WashLayer on={washing} />
        <View style={styles.flex}>{main}</View>
        <View onLayout={handleStripLayout}>{strip}</View>
        {overlays}
      </View>
    );
  }
  return (
    <ProjectLinksContext.Provider value={projects.viewKeyFor}>
      {layout}
    </ProjectLinksContext.Provider>
  );
}

const PAGE_SCROLL = "page";
/** The keys that sit over the bottom of the phone's board, on one line. */
const PHONE_BAR = 76;
const LOW_GAP = 6;
const LOW_BOTTOM = 4;
// With the chat on top, its head is the one toasts have to clear.
const ignoreHeadBottom = () => {};

/** The board as one page: it ends at the keyboard and brings the box typed in into view. */
function BoardPage({
  scrollRef,
  contentStyle,
  below,
  covered,
  children,
}: {
  scrollRef?: RefObject<ScrollView | null>;
  contentStyle: StyleProp<ViewStyle>;
  /** From the page's bottom to the bottom safe area: keys the keyboard covers first. */
  below: number;
  /** The page's own foot in the bottom safe area, which stays under the keyboard. */
  covered: number;
  children: ReactNode;
}): ReactElement {
  return (
    <AnswerTypingArea below={below}>
      <View style={styles.flex}>
        <KeptScrollView
          area={PAGE_SCROLL}
          scrollRef={scrollRef}
          style={styles.flex}
          contentStyle={contentStyle}
          covered={covered}
        >
          {children}
        </KeptScrollView>
        <KeyboardRoom below={below} />
      </View>
    </AnswerTypingArea>
  );
}

/** On a one-page board the gauges and the running script are a panel of their own. */
function PageInfo({
  gauges,
  jobs,
}: {
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
}): ReactElement | null {
  if (gauges.length === 0 && jobs.length === 0) return null;
  return (
    <Panel style={styles.stripPhone} testID="board-info">
      {gauges.map((gauge) => (
        <SegmentGauge key={gauge.key} gauge={gauge} />
      ))}
      <ScriptJobReadout jobs={jobs} onOpen={openScriptLog} />
    </Panel>
  );
}

/** The strip of a phone on its side: a thin row of small keys, so the question has the height. */
function BoardStrip({
  counts,
  onBack,
  children,
}: {
  counts: CatchUpCounts | null;
  onBack: () => void;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Panel style={styles.strip} testID="board-strip">
      <Key label={t("board.back")} small onPress={onBack} testID="board-back" />
      <ClockReadout style={styles.topClock} />
      <View style={styles.flex}>
        {counts ? <CatchUpLine counts={counts} short onOpen={openCatchUp} /> : null}
      </View>
      <View style={styles.stripKeys}>{children}</View>
    </Panel>
  );
}

/**
 * SEND and its legend: a lit window that says what goes ("5 answers / 3 projects"). The legend
 * is a key of its own: it opens the review of everything the SEND sends.
 */
function SendKey({
  answers,
  projects,
  sending,
  sendButton,
  phone,
}: {
  answers: number;
  projects: number;
  sending: boolean;
  sendButton: AnswersSendButton;
  /** Upright; else on its side, in the thin strip. */
  phone: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const lit = answers > 0;
  const keys = (
    <>
      {lit ? (
        <PressHighlight
          onPress={openReview}
          accessibilityRole="button"
          accessibilityLabel={t("board.reviewLabel", {
            answers: t("board.answersCount", { count: answers }),
            projects: t("board.projectsCount", { count: projects }),
          })}
          testID="board-send-review"
          style={[styles.sendLegend, phone ? null : styles.sendLegendLow]}
          highlightStyle={styles.sendLegendPressed}
        >
          <Text style={styles.sendLegendText} numberOfLines={1}>
            {t("board.answersCount", { count: answers })}
          </Text>
          <Text style={styles.sendLegendText} numberOfLines={1}>
            {t("board.projectsCount", { count: projects })}
          </Text>
        </PressHighlight>
      ) : null}
      <Key
        label={t(sending ? "settings.notifications.sending" : "board.send")}
        tone="lit"
        lamp="off"
        disabled={!lit || sending}
        {...sendButton}
        style={phone ? styles.sendPhone : styles.sendLow}
        testID="board-send"
        accessibilityLabel={sending ? undefined : sendButton.accessibilityLabel}
      />
    </>
  );
  // Straight in the phone's bar: a growing group around a growing key measures as wide as the bar,
  // and Android then keeps room for a second line that is not there.
  return phone ? keys : <View style={styles.sendGroup}>{keys}</View>;
}

function ClockReadout({ style }: { style?: StyleProp<ViewStyle> }): ReactElement {
  const now = useNow(MINUTE_MS);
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
  seconds = true,
  tone = "ask",
}: {
  since: number | null;
  seconds?: boolean;
  tone?: "ask" | "green";
}): ReactElement | null {
  if (since === null) return null;
  return (
    <ElapsedReadout since={since} seconds={seconds} tone={tone} textStyle={styles.waitSmall} />
  );
}

interface BigAreaProps {
  mode: BoardMode;
  view: BoardView;
  chats: readonly NeedsYouChat[];
  queue: BoardQueue;
  /** The chat shown beside the round; null while the chat side is closed. */
  side: BoardChatTarget | null;
  /** Where that chat stands once it no longer waits. */
  held: HeldChat;
  answerFor: AnswerFor;
  hostLabels: ReadonlyMap<string, string>;
  onHeadBottom: (bottom: number | null) => void;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  todos: readonly BoardTodo[];
  /** A to-do's run the owner opened: it takes the big area until he closes it. */
  todoRun: BoardTodoRun | null;
  replies: readonly BoardReply[];
  readyChats: readonly ReadyChat[];
  working: readonly WorkingChat[];
  projects: ReturnType<typeof useBoardProjects>;
  catchUp: CatchUpCounts;
}

/** What the big area shows besides the round: a list, a project, a log or a run. */
function BigListView(props: BigAreaProps & { phone: boolean }): ReactElement | null {
  const { view, phone, hostLabels } = props;
  // The wide board's head has Close.
  const onClose = props.mode === "wide" ? null : showRound;
  if (view.kind === "todo") {
    if (!props.todoRun) return null;
    const { todo, label } = props.todoRun;
    return (
      <TodoRunView
        todo={todo}
        label={label}
        hostLabel={hostLabels.get(todo.row.serverId) ?? todo.row.serverId}
        onClose={showRound}
      />
    );
  }
  if (view.kind === "review") return <ReviewBig {...props} onClose={onClose} />;
  if (view.kind === "ready") {
    return (
      <ReadyView
        chats={props.readyChats}
        filter={view.filter}
        reply={view.reply ?? null}
        hostLabels={hostLabels}
        phone={phone}
        onClose={onClose}
      />
    );
  }
  if (view.kind === "project") {
    return <ProjectBig {...props} viewKey={view.viewKey} onClose={onClose} />;
  }
  if (view.kind === "markup") return <BoardMarkUpPad pad={view.pad} phone={phone} />;
  if (view.kind === "script") {
    const job = props.jobs.find((entry) => entry.key === view.key);
    return job ? (
      <ScriptLogView job={job} phone={phone} onClose={onClose} />
    ) : (
      <EndedView phone={phone} onClose={onClose} />
    );
  }
  return null;
}

function ReviewBig({
  chats,
  answerFor,
  replies,
  phone,
  onClose,
}: BigAreaProps & { phone: boolean; onClose: (() => void) | null }): ReactElement {
  const groups = useMemo(
    () => listReviewGroups(chats, answerFor, replies),
    [answerFor, chats, replies],
  );
  return <ReviewView groups={groups} phone={phone} onClose={onClose} />;
}

function ProjectBig({
  viewKey,
  chats,
  working,
  readyChats,
  projects,
  hostLabels,
  phone,
  onClose,
}: BigAreaProps & {
  phone: boolean;
  viewKey: string;
  onClose: (() => void) | null;
}): ReactElement {
  const project = projects.projects.find((entry) => entry.viewKey === viewKey) ?? null;
  const groups = useMemo(
    () =>
      groupProjectChats(project ?? { viewKey, hosts: [] }, {
        needYou: chats,
        working,
        ready: readyChats,
      }),
    [chats, project, readyChats, viewKey, working],
  );
  if (!project && projects.isInitialLoad) return <View testID="board-project" />;
  return (
    <ProjectView
      project={project}
      groups={groups}
      hostLabels={hostLabels}
      phone={phone}
      onClose={onClose}
    />
  );
}

/** A script whose log was open has ended: it left the running list. */
function EndedView({
  phone,
  onClose,
}: {
  phone: boolean;
  onClose: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={phone ? null : styles.flex} testID="board-script-log">
      <BigViewHead title={t("board.scriptLog")} onClose={onClose} />
      <Text style={[styles.notice, phone ? styles.noticePhone : null]}>
        {t("board.scriptEnded")}
      </Text>
    </View>
  );
}

function bigStyle(mode: BoardMode): StyleProp<ViewStyle> {
  if (mode === "phone") return styles.bigPhone;
  return mode === "low" ? styles.bigLow : [styles.bigLow, styles.flex];
}

function BigArea(props: BigAreaProps): ReactElement {
  const { mode, view, queue, side, answerFor, hostLabels, chats } = props;
  // In a page the big area is as high as what it shows.
  const phone = mode === "phone" || mode === "low";
  const focus = queue.focus;
  let content: ReactElement | null = null;
  if (view.kind !== "round") content = <BigListView {...props} phone={phone} />;
  else if (focus)
    content = (
      <RoundView
        mode={mode}
        chat={focus}
        chats={chats}
        answerFor={answerFor}
        todos={props.todos}
        hostLabel={hostLabels.get(focus.serverId) ?? focus.serverId}
        chatOpen={side !== null}
        onHeadBottom={side && mode === "phone" ? ignoreHeadBottom : props.onHeadBottom}
      />
    );
  else if (side)
    content = (
      <HeldView
        target={side}
        chats={chats}
        held={props.held}
        answerFor={answerFor}
        hostLabel={hostLabels.get(side.serverId) ?? side.serverId}
        phone={phone}
      />
    );
  else content = <IdleView gauges={props.gauges} jobs={props.jobs} catchUp={props.catchUp} />;
  return (
    <Panel style={[styles.big, bigStyle(mode)]} testID="board-big">
      {content}
    </Panel>
  );
}

function IdleView({
  gauges,
  jobs,
  catchUp,
}: {
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  catchUp: CatchUpCounts;
}): ReactElement {
  const { i18n } = useTranslation();
  const date = new Date(useNow(MINUTE_MS));
  return (
    <View style={styles.idle} testID="board-idle">
      <View style={styles.idleClockRow}>
        <Readout textStyle={styles.idleClock}>
          {date.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" })}
        </Readout>
        <View style={styles.idleDate}>
          <Text style={styles.idleDay}>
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
            <SegmentGauge key={gauge.key} gauge={gauge} />
          ))}
        </View>
      ) : null}
      {jobs.length > 0 ? (
        <View style={styles.idleScript}>
          <ScriptJobReadout jobs={jobs} onOpen={openScriptLog} />
        </View>
      ) : null}
      <View style={styles.idleNote}>
        <CatchUpLine counts={catchUp} onOpen={openCatchUp} />
      </View>
    </View>
  );
}

function RoundView({
  mode,
  chat,
  chats,
  answerFor,
  todos,
  hostLabel,
  chatOpen,
  onHeadBottom,
}: {
  mode: BoardMode;
  chat: NeedsYouChat;
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  todos: readonly BoardTodo[];
  hostLabel: string;
  /** Its chat shows beside it, so it needs no key to open it. */
  chatOpen: boolean;
  onHeadBottom: (bottom: number | null) => void;
}): ReactElement {
  const { t } = useTranslation();
  // On its side a phone has a head of one row, with Next chat in it, so the question starts right
  // under it. Beside its chat (`split`) it scrolls by itself, and the chat's own head has the
  // project and the host.
  const low = mode !== "phone";
  const split = mode === "split";
  // Beside its chat the keyboard leaves about 330 points: while he types they all go to the card,
  // and its row to his words. The chat's own head still names it, and everything is back with the
  // keyboard down. Elsewhere the question scrolls with its page, so nothing has to go.
  const typingInLittleRoom = useTypingInLittleRoom();
  const onlyCards = split && typingInLittleRoom;
  const questions = useMemo(() => listBoardQuestions(chat), [chat]);
  const headRef = useRef<View>(null);
  const handleHeadLayout = useCallback(() => {
    headRef.current?.measureInWindow((_x, y, _width, height) => onHeadBottom(y + height));
  }, [onHeadBottom]);
  useEffect(() => () => onHeadBottom(null), [onHeadBottom]);
  const answeredCount = questions.filter((entry) =>
    isQuestionAnswered(answerFor(chat.serverId, entry.agentId, entry.question)),
  ).length;
  const handleOpenChat = useCallback(() => openRoundChat(chat), [chat]);
  const bigTodos = useMemo(() => bigCommandTodos(chat, todos), [chat, todos]);
  const body = (
    <RoundBody
      low={low}
      onlyWords={onlyCards}
      chat={chat}
      questions={questions}
      answerFor={answerFor}
      bigTodos={bigTodos}
      onOpenChat={chatOpen ? null : handleOpenChat}
    />
  );
  const foot = (
    <RoundFoot
      wide={split}
      hasNext={!low}
      chat={chat}
      chats={chats}
      hasQuestions={questions.length > 0}
      answerFor={answerFor}
    />
  );

  return (
    <View style={split ? styles.flex : null} testID={`board-chat-${chat.workspaceId}`}>
      {onlyCards ? null : (
        <View
          ref={headRef}
          onLayout={handleHeadLayout}
          style={low ? styles.headLow : styles.headPhone}
        >
          <View style={[styles.headText, low ? styles.headTextLow : null]}>
            <View style={[styles.crumb, low ? styles.crumbLow : null]}>
              {split ? null : (
                <ProjectLink
                  serverId={chat.serverId}
                  projectId={chat.projectId}
                  name={chat.projectName}
                  textStyle={styles.crumbText}
                  testID="board-crumb-project"
                />
              )}
              <Text
                style={[styles.crumbText, styles.crumbTitle]}
                numberOfLines={low ? 1 : undefined}
              >
                {chat.title}
              </Text>
              {split ? null : <HostChip label={hostLabel} />}
            </View>
            {questions.length > 0 ? (
              <View style={styles.meta}>
                {low ? null : (
                  <Text style={styles.metaText}>
                    {t("board.questions", { count: questions.length })}
                    {answeredCount > 0 ? (
                      <Text style={styles.metaAnswered}>
                        {`  ·  ${t("board.answered", { count: answeredCount })}`}
                      </Text>
                    ) : null}
                  </Text>
                )}
                <QuestionLamps chat={chat} answerFor={answerFor} />
              </View>
            ) : null}
          </View>
          <View style={low ? styles.headSideLow : styles.headSidePhone}>
            <View style={styles.waitBox}>
              {low ? null : <Engraved style={styles.waitLabel}>{t("board.waiting")}</Engraved>}
              <WaitTimer since={chat.waitingSince} />
            </View>
            {chatOpen ? null : (
              <Key
                label={t("board.openChat")}
                small
                onPress={handleOpenChat}
                testID="board-open-chat"
              />
            )}
            {low ? <NextChatKey chat={chat} chats={chats} answerFor={answerFor} small /> : null}
          </View>
        </View>
      )}
      {split ? (
        <View style={styles.body}>
          <AnswerScrollView style={styles.flex} contentContainerStyle={styles.bodyContent}>
            {body}
            {onlyCards ? null : foot}
          </AnswerScrollView>
        </View>
      ) : (
        <>
          <View style={styles.bodyPhone}>{body}</View>
          {foot}
        </>
      )}
    </View>
  );
}

function RoundBody({
  low,
  onlyWords,
  chat,
  questions,
  answerFor,
  bigTodos,
  onOpenChat,
}: {
  low: boolean;
  /** He types in a narrow card: its row has the box and Set only. */
  onlyWords: boolean;
  chat: NeedsYouChat;
  questions: ReturnType<typeof listBoardQuestions>;
  answerFor: AnswerFor;
  bigTodos: readonly BigTodo[];
  /** Null while the chat already shows beside the question. */
  onOpenChat: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const failure = useBoardPlace((state) => findSendFailure(state.sendFailures, chat));
  const hasCards = questions.length > 0 || chat.permissions.length > 0;
  return (
    <View style={styles.cards}>
      {failure ? (
        <SendFailureNote failure={failure} testID={`board-not-sent-${chat.workspaceId}`} />
      ) : null}
      {chat.permissions.map((permission) => (
        <CardWithBoxes key={permission.key} style={styles.permission}>
          <Engraved>{t("board.permission")}</Engraved>
          {/* In the app's own theme, as in the chat: a dark one is lost where the card redraws alone. */}
          <PermissionRequestCard permission={permission} serverId={chat.serverId} isUncapped />
        </CardWithBoxes>
      ))}
      {chat.waitingCommands.length > 0 && bigTodos.length === 0 ? (
        <Text style={[styles.notice, styles.noticePhone]}>
          {t("needsYou.commandsWaiting", {
            commands: firstAndMore(t, chat.waitingCommandNames ?? chat.waitingCommands),
          })}
        </Text>
      ) : null}
      {bigTodos.map((big) => (
        <CommandCard
          key={big.todo.row.key}
          big={big}
          phone
          onOpenChat={onOpenChat}
          onRun={runTodo}
        />
      ))}
      {!hasCards && chat.waitingCommands.length === 0 ? (
        <View style={styles.proseAsk}>
          <Text style={[styles.notice, styles.noticePhone]}>
            {t(onOpenChat ? "needsYou.answerInChat" : "board.answerInThisChat")}
          </Text>
          {onOpenChat ? (
            <Key
              label={t("board.openChat")}
              tone="lit"
              onPress={onOpenChat}
              testID="board-open-chat-lit"
            />
          ) : null}
        </View>
      ) : null}
      {questions.map((entry) => (
        <BoardQuestionCard
          key={entry.key}
          serverId={chat.serverId}
          agentId={entry.agentId}
          question={entry.question}
          answer={answerFor(chat.serverId, entry.agentId, entry.question)}
          low={low}
          onlyWords={onlyWords}
        />
      ))}
    </View>
  );
}

/** The words beside Next chat: how many still wait on him, or that every chat is answered. */
function FootNote({
  wide,
  allAnswered,
  waitingCount,
}: {
  wide: boolean;
  allAnswered: boolean;
  waitingCount: number;
}): ReactElement | null {
  const { t } = useTranslation();
  if (allAnswered) {
    return (
      <Text style={[styles.othersLabel, styles.allAnswered]} testID="board-all-answered">
        {t("board.allAnsweredNote")}
      </Text>
    );
  }
  if (wide && waitingCount > 0) {
    return (
      <Text style={styles.othersLabel}>{t("board.othersWaiting", { count: waitingCount })}</Text>
    );
  }
  return null;
}

/** Next chat skips chats he has fully answered; it never moves by itself. */
function NextChatKey({
  chat,
  chats,
  answerFor,
  small = false,
  style,
}: {
  chat: NeedsYouChat;
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  small?: boolean;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  const nextKey = useMemo(
    () => nextChatKey(chats, chat.key, answerFor),
    [answerFor, chat.key, chats],
  );
  const allAnswered = useMemo(() => allChatsAnswered(chats, answerFor), [answerFor, chats]);
  const handlePress = useCallback(() => {
    if (nextKey) afterTyping(() => focusBoardChat(nextKey));
  }, [nextKey]);
  return (
    <Key
      label={t(allAnswered ? "board.allAnswered" : "board.nextChat")}
      small={small}
      lamp={nextKey ? "on" : "off"}
      disabled={!nextKey}
      onPress={handlePress}
      arrow={!allAnswered}
      style={style}
      testID="board-next-chat"
    />
  );
}

function RoundFoot({
  wide,
  hasNext,
  chat,
  chats,
  hasQuestions,
  answerFor,
}: {
  /** The board's page is not under it, so it says how many others wait. */
  wide: boolean;
  /** Next chat is here, not in the head. */
  hasNext: boolean;
  chat: NeedsYouChat;
  chats: readonly NeedsYouChat[];
  hasQuestions: boolean;
  answerFor: AnswerFor;
}): ReactElement {
  const { t } = useTranslation();
  const chatPicks = useMemo(() => listPicksToTake([chat], answerFor), [answerFor, chat]);
  const allPicks = useMemo(() => listPicksToTake(chats, answerFor), [answerFor, chats]);
  const handleChatPicks = useCallback(() => takePicks(chatPicks), [chatPicks]);
  const handleAllPicks = useCallback(() => takePicks(allPicks), [allPicks]);
  const allAnswered = useMemo(() => allChatsAnswered(chats, answerFor), [answerFor, chats]);
  const waitingCount = chats.filter(
    (entry) => entry.key !== chat.key && !isChatFullyAnswered(entry, answerFor),
  ).length;
  return (
    <View style={styles.foot}>
      {hasQuestions ? (
        <Key
          label={t("board.allPicks")}
          tone="lit"
          disabled={chatPicks.length === 0}
          onPress={handleChatPicks}
          style={styles.footKey}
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
      {hasNext ? (
        <NextChatKey chat={chat} chats={chats} answerFor={answerFor} style={styles.footNext} />
      ) : null}
      <FootNote wide={wide} allAnswered={allAnswered} waitingCount={waitingCount} />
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

/** The rail's head: the catch-up line, then the three annunciators. */
function CountsPanel({
  needYou,
  working,
  ready,
  catchUp,
  flashing,
  onWorking,
}: {
  needYou: number;
  working: number;
  ready: number;
  catchUp: CatchUpCounts;
  flashing: boolean;
  onWorking: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Panel style={styles.countsPanel}>
      <CatchUpLine counts={catchUp} onOpen={openCatchUp} />
      <View style={styles.counts}>
        <Annunciator
          count={needYou}
          label={t("board.needYou")}
          tone="ask"
          flashing={flashing}
          onPress={showRound}
          testID="board-count-need-you"
        />
        <Annunciator
          count={ready}
          label={t("board.ready")}
          tone="amber"
          onPress={openReady}
          testID="board-count-ready"
        />
        <Annunciator
          count={working}
          label={t("board.working")}
          tone="green"
          onPress={onWorking}
          testID="board-count-working"
        />
      </View>
    </Panel>
  );
}

function RailBlock({
  title,
  count,
  empty,
  children,
  testID,
}: {
  title: string;
  count: number;
  /** Null while nobody knows whether it is empty; the box is left out then. */
  empty: string | null;
  children: ReactElement[];
  testID: string;
}): ReactElement | null {
  if (children.length === 0 && empty === null) return null;
  const rows = children.length > 0 ? children : <Text style={styles.none}>{empty}</Text>;
  return (
    <Panel style={styles.block} testID={testID}>
      <View style={styles.blockHead}>
        <Engraved>{title}</Engraved>
        <Text style={styles.blockCount}>{count}</Text>
      </View>
      <View style={styles.blockRows}>{rows}</View>
    </Panel>
  );
}

function NextUpBlock({
  chats,
  answerFor,
  hostLabels,
}: {
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  hostLabels: ReadonlyMap<string, string>;
}): ReactElement {
  const { t } = useTranslation();
  const idle = useIdleWords("board.nothingElse");
  return (
    <RailBlock title={t("board.nextUp")} count={chats.length} empty={idle} testID="board-next-up">
      {chats.map((chat) => (
        <NextUpRow
          key={chat.key}
          chat={chat}
          answerFor={answerFor}
          hostLabel={hostLabels.get(chat.serverId) ?? chat.serverId}
        />
      ))}
    </RailBlock>
  );
}

function NextUpRow({
  chat,
  answerFor,
  hostLabel,
}: {
  chat: NeedsYouChat;
  answerFor: AnswerFor;
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => afterTyping(() => focusBoardChat(chat.key)), [chat.key]);
  const notSent = useBoardPlace((state) => findSendFailure(state.sendFailures, chat) !== null);
  const kind = notSent ? t("board.notSent") : describeAsk(chat, t);
  return (
    <RailRow
      chat={chat}
      label={[chat.title, chat.projectName, kind].filter(Boolean).join(", ")}
      onPress={handlePress}
      testID={`board-next-${chat.workspaceId}`}
      projectTestID={`board-next-project-${chat.workspaceId}`}
      hostLabel={hostLabel}
      kind={kind}
      failed={notSent}
    >
      <WaitTimer since={chat.waitingSince} seconds={false} />
      <QuestionLamps chat={chat} answerFor={answerFor} />
    </RailRow>
  );
}

/**
 * A chat in a list of the page. The row's key lies under its words, beside the project's key and not
 * around it: a button inside a button is invalid HTML. The words let presses through to it.
 */
function RailRow({
  chat,
  label,
  onPress,
  testID,
  projectTestID,
  working = false,
  hostLabel,
  kind,
  failed = false,
  children,
}: {
  chat: Pick<WorkingChat, "serverId" | "projectId" | "projectName" | "title">;
  label: string;
  onPress: () => void;
  testID: string;
  projectTestID: string;
  working?: boolean;
  hostLabel: string;
  /** What it asks for, in a few words. */
  kind?: string;
  failed?: boolean;
  /** Its timer and lamps, on the right. */
  children: ReactNode;
}): ReactElement {
  return (
    <View style={styles.row}>
      <PressHighlight
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        testID={testID}
        style={styles.rowKey}
        highlightStyle={styles.rowKeyPressed}
      />
      {working ? (
        <View pointerEvents="none">
          <Lamp on tone="green" small />
        </View>
      ) : null}
      <View style={styles.rowText} pointerEvents="box-none">
        <View pointerEvents="none">
          <Text style={styles.rowTitle} numberOfLines={1}>
            {chat.title}
          </Text>
        </View>
        <View style={styles.rowSub} pointerEvents="box-none">
          <ProjectLink
            serverId={chat.serverId}
            projectId={chat.projectId}
            name={chat.projectName}
            style={styles.rowProjectKey}
            textStyle={styles.rowProject}
            compact
            testID={projectTestID}
          />
          <View style={styles.rowSubWords} pointerEvents="none">
            <HostChip label={hostLabel} small />
            {kind ? (
              <Text style={[styles.rowSubText, failed ? styles.notSent : null]} numberOfLines={1}>
                {kind}
              </Text>
            ) : null}
          </View>
        </View>
      </View>
      <View style={styles.rowSide} pointerEvents="none">
        {children}
      </View>
    </View>
  );
}

function RunningBlock({
  chats,
  hostLabels,
}: {
  chats: readonly WorkingChat[];
  hostLabels: ReadonlyMap<string, string>;
}): ReactElement {
  const { t } = useTranslation();
  const idle = useIdleWords("board.nothingRunning");
  return (
    <RailBlock
      title={t("board.runningNow")}
      count={chats.length}
      empty={idle}
      testID="board-running"
    >
      {chats.map((chat) => (
        <RunningRow
          key={chat.key}
          chat={chat}
          hostLabel={hostLabels.get(chat.serverId) ?? chat.serverId}
        />
      ))}
    </RailBlock>
  );
}

function RunningRow({ chat, hostLabel }: { chat: WorkingChat; hostLabel: string }): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(
    () => afterTyping(() => openChatOnBoard(chat, null, { tab: "working" })),
    [chat],
  );
  return (
    <RailRow
      chat={chat}
      label={[chat.title, chat.projectName, t("board.working")].filter(Boolean).join(", ")}
      onPress={handlePress}
      testID={`board-running-${chat.workspaceId}`}
      projectTestID={`board-running-project-${chat.workspaceId}`}
      working
      hostLabel={hostLabel}
    >
      <WaitTimer since={chat.runningSince} tone="green" seconds={false} />
    </RailRow>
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
  lowGap: {
    gap: LOW_GAP,
  },
  // Wraps, so on a narrow phone with big text the clock goes under the rest.
  topBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 10,
    rowGap: 6,
    paddingHorizontal: 12,
    paddingBottom: 6,
    backgroundColor: "#141519",
    borderBottomWidth: 1,
    borderBottomColor: "#050506",
    boxShadow: "0 1px 0 rgba(255,255,255,0.05)",
  },
  // Never narrower than its words: the row wraps before it squeezes them.
  topTitle: {
    flexGrow: 1,
    flexShrink: 0,
    maxWidth: "100%",
    color: BOARD.text,
    fontSize: boardText(theme, 16),
    fontWeight: "700",
  },
  topClock: {
    alignSelf: "center",
  },
  topBarClock: {
    alignSelf: "center",
    marginLeft: "auto",
  },
  phoneContent: {
    gap: 12,
    paddingTop: 12,
    paddingHorizontal: 10,
  },
  awayPhone: {
    paddingHorizontal: 6,
  },
  // One line, close to the question: this window has no height to give.
  awayLow: {
    marginBottom: -8,
  },
  lowContent: {
    gap: 12,
  },
  sheetBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 12,
    borderRadius: 0,
  },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
  // With big text SEND takes a line of its own instead of running off the screen.
  bottomBarKeys: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 12,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  strip: {
    flexDirection: "row",
    // As under the phone's page: big text takes a second line, never the edge.
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
    paddingTop: 6,
    paddingBottom: 2,
    paddingLeft: 12,
    paddingRight: 10,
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
  // Grows only on a line of its own: beside SEND, SEND takes the room.
  newChatPhone: {
    flexGrow: 1,
  },
  sendPhone: {
    flexGrow: 9999,
  },
  sendLow: {
    minWidth: 112,
    minHeight: 44,
  },
  sendGroup: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
  },
  sendLegend: {
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 9,
    borderRadius: 10,
    backgroundColor: BOARD.window,
    boxShadow: BOARD.windowShadow,
  },
  sendLegendLow: {
    minHeight: 44,
  },
  sendLegendPressed: {
    backgroundColor: "#1d1d12",
  },
  sendLegendText: {
    color: BOARD.lcd,
    fontFamily: theme.fontFamily.mono,
    fontSize: boardText(theme, 13),
    lineHeight: boardText(theme, 17),
    fontWeight: "700",
    textShadow: `0 0 6px ${BOARD.lcdGlow}`,
  },
  big: {
    overflow: "hidden",
  },
  bigLow: {
    paddingTop: 8,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  bigPhone: {
    paddingTop: 14,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  headPhone: {
    alignItems: "flex-start",
    gap: 10,
  },
  headLow: {
    flexDirection: "row",
    alignItems: "center",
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
  headTextLow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 0,
  },
  crumbLow: {
    flexShrink: 1,
    minWidth: 0,
    flexWrap: "nowrap",
  },
  crumbText: {
    flexShrink: 1,
    color: "#cfcfd7",
    fontSize: boardText(theme, 14.5),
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
    fontSize: boardText(theme, 14),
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
  headSidePhone: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    alignSelf: "stretch",
    gap: 10,
    paddingLeft: 2,
  },
  headSideLow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  waitBox: {
    alignItems: "flex-end",
    gap: 4,
  },
  waitLabel: {
    fontSize: boardText(theme, 10.5),
  },
  waitSmall: {
    fontSize: boardText(theme, 13),
  },
  // It scrolls, so the cards go on to the panel's edge.
  body: {
    flex: 1,
    minHeight: 0,
    marginTop: 6,
    marginBottom: -8,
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
    fontSize: boardText(theme, 19),
    lineHeight: boardText(theme, 28),
    paddingHorizontal: 6,
  },
  noticePhone: {
    fontSize: boardText(theme, 15.5),
    lineHeight: boardText(theme, 22),
    paddingHorizontal: 2,
  },
  foot: {
    flexDirection: "row",
    alignItems: "flex-start",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 6,
    marginHorizontal: -14,
    paddingTop: 12,
    paddingHorizontal: 14,
    borderTopWidth: 1,
    borderTopColor: "#0a0a0c",
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.05)",
  },
  footKey: {
    flexGrow: 1,
  },
  // A row of its own above the note, so neither the note nor its own words ever move it.
  footNext: {
    flexBasis: "100%",
  },
  othersLabel: {
    // Its own words' width, so with too little room beside the keys it takes the next line whole.
    // It may not shrink: Android would squeeze it to a letter per line instead of moving it down.
    flexGrow: 1,
    flexShrink: 0,
    maxWidth: "100%",
    alignSelf: "center",
    textAlign: "right",
    color: BOARD.muted,
    fontSize: boardText(theme, 12.5),
  },
  notSent: {
    color: BOARD.red,
  },
  allAnswered: {
    flexBasis: "100%",
    textAlign: "left",
    color: BOARD.greenText,
    fontSize: boardText(theme, 14),
    fontWeight: "600",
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
    fontSize: boardText(theme, 36),
    lineHeight: boardText(theme, 42),
  },
  idleDate: {
    gap: 2,
  },
  idleDay: {
    color: BOARD.text,
    fontSize: boardText(theme, 17),
    fontWeight: "600",
  },
  idleDateText: {
    color: BOARD.muted,
    fontSize: boardText(theme, 15),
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
  countsPanel: {
    gap: 2,
    paddingTop: 4,
    paddingHorizontal: 10,
    paddingBottom: 8,
  },
  counts: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 4,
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
    minHeight: 16,
  },
  blockCount: {
    color: "#e6e6ee",
    fontFamily: theme.fontFamily.mono,
    fontSize: boardText(theme, 12),
  },
  blockRows: {
    gap: 6,
  },
  none: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13),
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
  rowKey: {
    // Not absoluteFillObject: React Native 0.86 dropped it, so on a phone the key had no size.
    ...StyleSheet.absoluteFill,
    borderRadius: 9,
  },
  rowKeyPressed: {
    backgroundColor: "#16161b",
  },
  rowSubWords: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowTitle: {
    color: BOARD.text,
    fontSize: boardText(theme, 14.5),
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
    fontSize: boardText(theme, 12),
  },
  // Short enough that the middle of the row is always the row's own key.
  rowProjectKey: {
    maxWidth: "38%",
  },
  rowProject: {
    fontSize: boardText(theme, 12.5),
  },
  rowSide: {
    alignItems: "flex-end",
    gap: 6,
  },
}));
